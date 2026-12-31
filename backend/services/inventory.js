import { randomUUID } from 'node:crypto';
import { invalidate } from '../engine/dataset.js';
import { getSettings, getState } from '../lib/settings.js';

/**
 * The only function that changes items.available. Writes the ledger row in the same transaction.
 * The idempotency key makes every movement happen once, however often an event is delivered.
 * Returns the new balance, or null when this movement was already recorded.
 */
export async function move(c, { itemId, type, quantity, delta = quantity, key = randomUUID(), refType, refId, reason, source, userId }) {
  const { rows: [item] } = await c.query('SELECT available FROM items WHERE id = $1 FOR UPDATE', [itemId]);
  if (!item) throw new Error(`item ${itemId} not found`);
  const balance = item.available + delta;
  const { rowCount } = await c.query(`
    INSERT INTO stock_movements (item_id, type, quantity, delta, balance_after, ref_type, ref_id, reason, source, user_id, idempotency_key)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (idempotency_key) DO NOTHING`,
  [itemId, type, quantity, delta, balance, refType ?? null, refId == null ? null : String(refId), reason ?? null, source, userId ?? null, key]);
  if (!rowCount) return null;
  if (delta) {
    await c.query(`UPDATE items SET available = $2, updated_at = now(),
      restocked_at = CASE WHEN available <= 0 AND $2 > 0 AND $3 <> 'opening' THEN now() ELSE restocked_at END,
      last_received_at = CASE WHEN $3 = 'receipt' THEN now() ELSE last_received_at END WHERE id = $1`, [itemId, balance, type]);
  }
  invalidate();
  return balance;
}

/** Queues a stock change made here for Salla. Skipped for items that do not come from Salla. */
export async function queuePush(c, itemId, delta) {
  if (!delta) return;
  const { inventory } = await getSettings();
  if (!inventory.push_to_salla) return;
  await c.query(`INSERT INTO salla_outbox (item_id, delta) SELECT i.id, $2 FROM items i JOIN products p ON p.id = i.product_id
    WHERE i.id = $1 AND p.salla_id IS NOT NULL AND NOT i.unlimited`, [itemId, delta]);
}

/**
 * Brings the stock effect of one order in line with its status.
 *
 * order_items.deducted_qty holds what this order has already taken, so repeated webhooks, status changes back and
 * forth, and edited quantities each produce only the difference.
 *
 * Mode "salla": Salla has already changed its own stock. The movement is recorded with delta 0 and the balance
 * comes from Salla, so nothing is deducted twice.
 * Mode "app": this app deducts and sends the change to Salla.
 */
export async function applyOrder(c, orderId) {
  const { inventory } = await getSettings();
  const baseline = await getState('stock_baseline_at');
  const { rows: [order] } = await c.query('SELECT id, reference_id, status_slug, created_at FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  const { rows: lines } = await c.query('SELECT * FROM order_items WHERE order_id = $1 AND item_id IS NOT NULL ORDER BY id FOR UPDATE', [orderId]);
  const touched = [];
  for (const line of lines) {
    const want = inventory.deduct_statuses.includes(order.status_slug) ? line.quantity : inventory.restore_statuses.includes(order.status_slug) ? 0 : line.deducted_qty;
    const diff = want - line.deducted_qty;
    if (!diff) continue;
    const seq = line.stock_seq + 1;
    // Orders older than the opening balance are already inside it.
    const old = line.stock_seq === 0 && (!baseline || order.created_at < new Date(baseline));
    if (!old) {
      const { rows: [item] } = await c.query('SELECT unlimited FROM items WHERE id = $1', [line.item_id]);
      const ours = inventory.mode === 'app' && !item.unlimited;
      await move(c, {
        itemId: line.item_id, type: diff > 0 ? 'sale' : 'sale_reversal', quantity: -diff, delta: ours ? -diff : 0, key: `order-line:${line.id}:${seq}`,
        refType: 'order', refId: order.reference_id ?? order.id, reason: order.status_slug, source: 'salla_order',
      });
      if (ours) await queuePush(c, line.item_id, -diff);
      touched.push(line.item_id);
    }
    await c.query('UPDATE order_items SET deducted_qty = $2, stock_seq = $3 WHERE id = $1', [line.id, want, seq]);
  }
  invalidate();
  return touched;
}
