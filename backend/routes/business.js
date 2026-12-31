import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { aiConfigured, config } from '../config.js';
import { one, query, rows } from '../db.js';
import { getDataset, invalidate } from '../engine/dataset.js';
import { audit } from '../lib/audit.js';
import { bad, notFound } from '../lib/errors.js';
import { SCHEMA, getSettings, setState, updateSettings } from '../lib/settings.js';
import { allow } from '../middleware/auth.js';
import { ask } from '../services/advisor.js';
import { buildTable, toCsv, toXlsx } from '../services/exports.js';
import { commitImport, previewImport } from '../services/imports.js';
import { channels, notify } from '../services/notify.js';
import { reportPdf, tablePdf } from '../services/pdf.js';
import { changeStatus, getOrder, listOrders, receive, saveOrder } from '../services/purchase-orders.js';
import { buildReport, listReports } from '../services/reports.js';
import { T } from '../../public/assets/js/i18n.js';

export const router = Router();
const langOf = (req) => (req.query.lang === 'en' ? 'en' : 'ar');

// ---- suppliers ----
router.get('/suppliers', async (_req, res) => res.json(await rows(`
  SELECT s.*, (SELECT count(*)::int FROM supplier_items WHERE supplier_id = s.id) AS items, h.orders, h.spent AS total_spent, h.last_order, d.days AS actual_days
  FROM suppliers s
  LEFT JOIN LATERAL (SELECT count(DISTINCT po.id)::int AS orders, COALESCE(sum(l.received * l.unit_cost), 0) AS spent, max(po.created_at) AS last_order FROM purchase_orders po JOIN purchase_order_lines l ON l.po_id = po.id WHERE po.supplier_id = s.id AND po.status IN ('approved','partial','completed')) h ON true
  LEFT JOIN LATERAL (SELECT round(avg(extract(epoch FROM f.first - po.approved_at) / 86400)::numeric, 1) AS days FROM purchase_orders po JOIN LATERAL (SELECT min(created_at) AS first FROM purchase_receipts WHERE po_id = po.id) f ON f.first IS NOT NULL WHERE po.supplier_id = s.id) d ON true
  ORDER BY s.active DESC, s.name`)));

router.get('/suppliers/:id', async (req, res) => {
  const supplier = await one('SELECT * FROM suppliers WHERE id = $1', [Number(req.params.id) || 0]);
  if (!supplier) throw notFound();
  const [items, orders] = await Promise.all([
    rows(`SELECT si.item_id, si.purchase_price, si.moq, si.preferred, p.name, i.variant_name AS variant, i.sku, i.available FROM supplier_items si JOIN items i ON i.id = si.item_id JOIN products p ON p.id = i.product_id WHERE si.supplier_id = $1 ORDER BY p.name`, [supplier.id]),
    rows(`SELECT po.id, po.number, po.status, po.created_at, (SELECT COALESCE(sum(quantity * unit_cost), 0) FROM purchase_order_lines WHERE po_id = po.id) AS total FROM purchase_orders po WHERE po.supplier_id = $1 ORDER BY po.id DESC LIMIT 100`, [supplier.id]),
  ]);
  res.json({ ...supplier, products: items, orders });
});

async function saveSupplier(req, res) {
  const b = req.body, id = req.params.id ? Number(req.params.id) : null;
  const text = (k, max = 300) => String(b[k] ?? '').trim().slice(0, max) || null;
  const int = (k) => { const v = b[k] === '' || b[k] == null ? null : Number(b[k]); if (v != null && (!Number.isInteger(v) || v < 0 || v > 100000)) throw bad('invalid_number', { field: k }); return v; };
  const values = [text('name'), text('contact_name'), text('email'), text('phone', 60), text('address', 500), int('lead_time_days'), int('moq'), text('payment_terms'), text('notes', 2000), b.active !== false];
  if (!values[0]) throw bad('name_required');
  if (values[2] && !/^\S+@\S+\.\S+$/.test(values[2])) throw bad('email_invalid');
  const row = id
    ? await one('UPDATE suppliers SET name=$2, contact_name=$3, email=$4, phone=$5, address=$6, lead_time_days=$7, moq=$8, payment_terms=$9, notes=$10, active=$11, updated_at=now() WHERE id=$1 RETURNING *', [id, ...values])
    : await one('INSERT INTO suppliers (name, contact_name, email, phone, address, lead_time_days, moq, payment_terms, notes, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', values);
  if (!row) throw notFound();
  await audit(req, id ? 'supplier.update' : 'supplier.create', 'supplier', row.id, { name: row.name });
  invalidate();
  res.status(id ? 200 : 201).json(row);
}
router.post('/suppliers', allow('suppliers.edit'), saveSupplier);
router.put('/suppliers/:id', allow('suppliers.edit'), saveSupplier);
router.put('/suppliers/:id/items/:item', allow('suppliers.edit'), async (req, res) => {
  const price = req.body.purchase_price === '' || req.body.purchase_price == null ? null : Number(req.body.purchase_price), moq = req.body.moq === '' || req.body.moq == null ? null : Number(req.body.moq);
  if ((price != null && !(price >= 0 && price < 1e9)) || (moq != null && (!Number.isInteger(moq) || moq < 0))) throw bad('invalid_number', { field: 'purchase_price' });
  const ids = [Number(req.params.id), Number(req.params.item)];
  if (!await one('SELECT 1 FROM suppliers s, items i WHERE s.id = $1 AND i.id = $2', ids)) throw notFound();
  await query(`INSERT INTO supplier_items (supplier_id, item_id, purchase_price, moq, preferred) VALUES ($1,$2,$3,$4, NOT EXISTS (SELECT 1 FROM supplier_items WHERE item_id = $2 AND preferred))
    ON CONFLICT (supplier_id, item_id) DO UPDATE SET purchase_price = $3, moq = $4`, [...ids, price, moq]);
  await audit(req, 'supplier.item', 'supplier', ids[0], { item: ids[1], price, moq });
  invalidate();
  res.json({ ok: true });
});
router.delete('/suppliers/:id/items/:item', allow('suppliers.edit'), async (req, res) => {
  await query('DELETE FROM supplier_items WHERE supplier_id = $1 AND item_id = $2', [Number(req.params.id), Number(req.params.item)]);
  await audit(req, 'supplier.item_remove', 'supplier', req.params.id, { item: Number(req.params.item) });
  invalidate();
  res.json({ ok: true });
});

// ---- purchase orders ----
router.get('/purchase-orders', async (req, res) => res.json(await listOrders(req.query.status)));
router.get('/purchase-orders/:id', async (req, res) => res.json(await getOrder(Number(req.params.id) || 0)));
router.post('/purchase-orders', allow('po.create'), async (req, res) => res.status(201).json(await saveOrder(req, null, req.body)));
router.put('/purchase-orders/:id', allow('po.create'), async (req, res) => res.json(await saveOrder(req, Number(req.params.id), req.body)));
router.post('/purchase-orders/:id/receive', allow('po.receive'), async (req, res) => res.json(await receive(req, Number(req.params.id), req.body)));
router.post('/purchase-orders/:id/:action', async (req, res) => res.json(await changeStatus(req, Number(req.params.id), req.params.action)));

// ---- reports, export, import ----
router.get('/reports', async (_req, res) => res.json(await listReports()));
router.post('/reports/:type', allow('export'), async (req, res) => {
  if (!['daily', 'weekly', 'monthly'].includes(req.params.type)) throw notFound();
  const report = await buildReport(req.params.type);
  await audit(req, 'report.build', 'report', report.id, { type: report.type });
  res.json({ id: report.id });
});
const reportOf = async (id) => (await one('SELECT id, data, created_at FROM reports WHERE id = $1', [Number(id) || 0])) ?? (() => { throw notFound(); })();
router.get('/reports/:id', async (req, res) => { const r = await reportOf(req.params.id); const { classes, ...data } = r.data; res.json({ id: r.id, created_at: r.created_at, ...data }); });
router.get('/reports/:id/pdf', async (req, res) => {
  const r = await reportOf(req.params.id);
  res.type('application/pdf').attachment(`report-${r.data.type}-${r.data.end}.pdf`).send(await reportPdf(r.data, langOf(req), req.can('finance.view')));
});

const KINDS = ['products', 'snapshot', 'restock', 'dead-stock', 'aging', 'alerts', 'finance', 'purchase-order'];
router.get('/export/:kind/:format', allow('export'), async (req, res) => {
  const { kind, format } = req.params;
  if (!KINDS.includes(kind) || !['csv', 'xlsx', 'pdf'].includes(format)) throw notFound();
  const days = Number(req.query.days);
  const table = await buildTable(kind, { lang: langOf(req), finance: req.can('finance.view'), id: Number(req.query.id), horizon: [7, 14, 30].includes(days) ? days : 30 });
  await audit(req, 'export', kind, req.query.id, { format, rows: table.rows.length });
  const [type, body] = format === 'csv' ? ['text/csv; charset=utf-8', toCsv(table)] : format === 'xlsx' ? ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await toXlsx(table)] : ['application/pdf', await tablePdf(table)];
  res.type(type).attachment(`${kind}-${table.today}.${format}`).send(body);
});

router.post('/import/:kind', allow('import'), express.raw({ type: () => true, limit: '5mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('import_empty');
  res.json(await previewImport(req, req.params.kind, String(req.query.filename ?? ''), req.body));
});
router.post('/imports/:id/commit', allow('import'), async (req, res) => res.json(await commitImport(req, Number(req.params.id))));

// ---- settings, activity, advisor ----
router.get('/settings', allow('settings'), async (_req, res) => res.json({ values: await getSettings(), schema: SCHEMA, channels: channels(), ai: { ready: aiConfigured(), key: Boolean(config.ai.apiKey), model: config.ai.model || null } }));
router.put('/settings', allow('settings'), async (req, res) => {
  const before = await getSettings();
  const after = await updateSettings(req.body, req.user.id);
  // Changing who owns the stock number starts a new baseline, so past orders are not deducted again.
  if (before.inventory.mode !== after.inventory.mode) await setState('stock_baseline_at', new Date().toISOString());
  await audit(req, 'settings.update', 'settings', null, { changed: Object.keys(req.body) });
  invalidate();
  res.json(after);
});
router.post('/settings/test-notification', allow('settings'), async (req, res) => {
  const settings = await getSettings();
  const lang = settings.general.default_language;
  res.json(await notify(settings, { subject: T(lang, 'mail.test'), text: T(lang, 'mail.test_body', { url: config.appUrl }) }));
});
router.get('/activity', allow('activity.view'), async (req, res) => res.json(await rows(`SELECT a.id, a.action, a.entity, a.entity_id, a.details, a.created_at, u.name AS user_name FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
  WHERE $1::bigint IS NULL OR a.id < $1 ORDER BY a.id DESC LIMIT 100`, [Number(req.query.before) || null])));

router.get('/advisor', async (req, res) => {
  const data = await getDataset();
  res.json({ ai: aiConfigured(), as_of: data.as_of, source: data.source, messages: (await rows('SELECT id, question, answer, engine, created_at FROM advisor_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 30', [req.user.id])).reverse() });
});
const askLimit = rateLimit({ windowMs: 60_000, limit: 10, skip: () => !aiConfigured(), keyGenerator: (req) => String(req.user.id), handler: (_q, res) => res.status(429).json({ error: 'too_many_questions', params: {} }) });
router.post('/advisor', askLimit, async (req, res) => {
  const question = String(req.body.question ?? '').trim();
  if (!question || question.length > 2000) throw bad('question_length');
  res.json(await ask(req.user, req.can('finance.view'), question, req.body.lang === 'en' ? 'en' : 'ar'));
});
router.delete('/advisor', async (req, res) => { await query('DELETE FROM advisor_messages WHERE user_id = $1', [req.user.id]); res.json({ ok: true }); });
