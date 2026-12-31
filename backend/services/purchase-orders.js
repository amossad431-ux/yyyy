import { invalidate } from '../engine/dataset.js';
import { one, rows, tx } from '../db.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { audit } from '../lib/audit.js';
import { move, queuePush } from './inventory.js';

const TOTAL = '(SELECT COALESCE(sum(l.quantity * l.unit_cost), 0) FROM purchase_order_lines l WHERE l.po_id = po.id)';

export const listOrders = (status) => rows(`
  SELECT po.*, s.name AS supplier_name, u.name AS created_by_name, a.name AS approved_by_name, ${TOTAL} AS total,
    (SELECT COALESCE(sum(quantity), 0)::int FROM purchase_order_lines WHERE po_id = po.id) AS units, (SELECT COALESCE(sum(received), 0)::int FROM purchase_order_lines WHERE po_id = po.id) AS received
  FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id LEFT JOIN users u ON u.id = po.created_by LEFT JOIN users a ON a.id = po.approved_by
  WHERE $1::text IS NULL OR po.status = $1 ORDER BY po.id DESC LIMIT 500`, [status || null]);

export async function getOrder(id) {
  const po = await one(`SELECT po.*, s.name AS supplier_name, s.email AS supplier_email, s.phone AS supplier_phone, s.payment_terms, u.name AS created_by_name, a.name AS approved_by_name, ${TOTAL} AS total
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id LEFT JOIN users u ON u.id = po.created_by LEFT JOIN users a ON a.id = po.approved_by WHERE po.id = $1`, [id]);
  if (!po) throw notFound();
  po.lines = await rows(`SELECT l.*, p.name, i.variant_name AS variant, i.sku, p.image_url AS image FROM purchase_order_lines l JOIN items i ON i.id = l.item_id JOIN products p ON p.id = i.product_id WHERE l.po_id = $1 ORDER BY l.id`, [id]);
  po.receipts = await rows('SELECT r.id, r.lines, r.created_at, u.name AS user_name FROM purchase_receipts r LEFT JOIN users u ON u.id = r.user_id WHERE r.po_id = $1 ORDER BY r.id', [id]);
  return po;
}

function checkLines(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 1000) throw bad('po_no_lines');
  const seen = new Set();
  return lines.map((l) => {
    const line = { item_id: Number(l.item_id), quantity: Number(l.quantity), unit_cost: Number(l.unit_cost) };
    if (!Number.isInteger(line.item_id) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 1e6 || !(line.unit_cost >= 0) || l.unit_cost === '' || l.unit_cost == null || seen.has(line.item_id)) throw bad('po_bad_line');
    seen.add(line.item_id);
    return line;
  });
}

export async function saveOrder(req, id, body) {
  const lines = checkLines(body.lines);
  const supplierId = Number(body.supplier_id);
  if (!await one('SELECT 1 FROM suppliers WHERE id = $1 AND active', [supplierId])) throw bad('supplier_required');
  const poId = await tx(async (c) => {
    let po;
    if (id) {
      po = (await c.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!po) throw notFound();
      if (po.status !== 'draft') throw conflict('po_not_draft');
      await c.query('UPDATE purchase_orders SET supplier_id = $2, expected_date = $3, notes = $4, updated_at = now() WHERE id = $1', [id, supplierId, body.expected_date || null, body.notes || null]);
      await c.query('DELETE FROM purchase_order_lines WHERE po_id = $1', [id]);
    } else {
      po = (await c.query(`INSERT INTO purchase_orders (number, supplier_id, expected_date, notes, created_by)
        VALUES ('PO-' || lpad(nextval('purchase_order_number_seq')::text, 5, '0'), $1, $2, $3, $4) RETURNING *`, [supplierId, body.expected_date || null, body.notes || null, req.user.id])).rows[0];
    }
    const found = (await c.query('SELECT count(*)::int AS n FROM items WHERE id = ANY($1)', [lines.map((l) => l.item_id)])).rows[0].n;
    if (found !== lines.length) throw bad('po_bad_line');
    for (const l of lines) await c.query('INSERT INTO purchase_order_lines (po_id, item_id, quantity, unit_cost) VALUES ($1,$2,$3,$4)', [po.id, l.item_id, l.quantity, l.unit_cost]);
    await audit(req, id ? 'po.update' : 'po.create', 'purchase_order', po.id, { number: po.number, lines: lines.length }, c);
    return po.id;
  });
  return getOrder(poId);
}

/** What each step needs: the current status and the permission of the person. */
const STEPS = {
  submit: { from: ['draft'], to: 'pending', permission: 'po.create' },
  reopen: { from: ['pending'], to: 'draft', permission: 'po.create' },
  approve: { from: ['pending'], to: 'approved', permission: 'po.approve' },
  cancel: { from: ['draft', 'pending', 'approved', 'partial'], to: 'cancelled', permission: 'po.approve' },
};

export async function changeStatus(req, id, action) {
  const step = STEPS[action];
  if (!step) throw notFound();
  if (!req.can(step.permission)) throw forbidden();
  await tx(async (c) => {
    const po = (await c.query(`SELECT po.*, ${TOTAL} AS total FROM purchase_orders po WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!po) throw notFound();
    if (!step.from.includes(po.status)) throw conflict('po_wrong_status');
    if (action === 'approve' && req.user.role !== 'owner') {
      const { inventory } = await getSettings();
      if (po.created_by === req.user.id) throw conflict('po_own_approval');
      if (po.total > inventory.po_approval_limit) throw conflict('po_over_limit', { limit: inventory.po_approval_limit });
    }
    await c.query(`UPDATE purchase_orders SET status = $2, updated_at = now(), approved_by = CASE WHEN $2 = 'approved' THEN $3::bigint ELSE approved_by END,
      approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END WHERE id = $1`, [id, step.to, req.user.id]);
    await audit(req, `po.${action}`, 'purchase_order', id, { number: po.number, total: po.total }, c);
  });
  invalidate();
  return getOrder(id);
}

/** Books received goods: stock goes up, the item cost is updated on request, and Salla is told. */
export async function receive(req, id, body) {
  const requestId = String(body.request_id ?? '');
  if (!/^[\w-]{8,64}$/.test(requestId)) throw bad('invalid_request');
  const wanted = (body.lines ?? []).map((l) => ({ id: Number(l.id), quantity: Number(l.quantity) })).filter((l) => l.quantity !== 0);
  if (!wanted.length || wanted.some((l) => !Number.isInteger(l.quantity) || l.quantity < 0)) throw bad('po_nothing_received');
  await tx(async (c) => {
    const po = (await c.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!po) throw notFound();
    if ((await c.query('SELECT 1 FROM purchase_receipts WHERE request_id = $1', [requestId])).rowCount) return;
    if (!['approved', 'partial'].includes(po.status)) throw conflict('po_wrong_status');
    const receipt = (await c.query('INSERT INTO purchase_receipts (po_id, request_id, lines, user_id) VALUES ($1,$2,$3,$4) RETURNING id', [id, requestId, JSON.stringify(wanted), req.user.id])).rows[0];
    for (const w of wanted) {
      const line = (await c.query('SELECT * FROM purchase_order_lines WHERE id = $1 AND po_id = $2 FOR UPDATE', [w.id, id])).rows[0];
      if (!line) throw bad('po_bad_line');
      if (line.received + w.quantity > line.quantity) throw bad('po_too_many', { max: line.quantity - line.received });
      await c.query('UPDATE purchase_order_lines SET received = received + $2 WHERE id = $1', [w.id, w.quantity]);
      await move(c, { itemId: line.item_id, type: 'receipt', quantity: w.quantity, key: `receipt:${receipt.id}:${line.id}`, refType: 'purchase_order', refId: po.number, source: 'purchase_order', userId: req.user.id });
      await queuePush(c, line.item_id, w.quantity);
      if (body.update_cost && req.can('finance.view')) await c.query(`UPDATE items SET cost = $2, cost_source = 'receipt' WHERE id = $1`, [line.item_id, line.unit_cost]);
      await c.query(`INSERT INTO supplier_items (supplier_id, item_id, purchase_price, preferred)
        VALUES ($1,$2,$3, NOT EXISTS (SELECT 1 FROM supplier_items WHERE item_id = $2 AND preferred)) ON CONFLICT (supplier_id, item_id) DO UPDATE SET purchase_price = $3`, [po.supplier_id, line.item_id, line.unit_cost]);
    }
    const open = (await c.query('SELECT 1 FROM purchase_order_lines WHERE po_id = $1 AND received < quantity LIMIT 1', [id])).rowCount;
    await c.query('UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1', [id, open ? 'partial' : 'completed']);
    await audit(req, 'po.receive', 'purchase_order', id, { number: po.number, units: wanted.reduce((n, l) => n + l.quantity, 0) }, c);
  });
  invalidate();
  return getOrder(id);
}
