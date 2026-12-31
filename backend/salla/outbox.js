import { one, query, withLock } from '../db.js';
import { invalidate } from '../engine/dataset.js';
import { api } from './client.js';
import { mapProduct } from './mapper.js';
import { isConnected } from './sync.js';

const MAX = 8;

async function read(item) {
  const { data } = await api('GET', `/products/${item.salla_id}`);
  const found = mapProduct(data).items.find((i) => (i.variant_id ?? null) === item.salla_variant_id);
  if (!found) throw new Error('the item no longer exists in Salla');
  return found.quantity;
}
const write = (item, quantity) => (item.salla_variant_id
  ? api('PUT', `/products/variants/${item.salla_variant_id}`, { body: { stock_quantity: quantity } })
  : api('PUT', `/products/${item.salla_id}`, { body: { quantity } }));

/**
 * Sends one stock change to Salla.
 *
 * Salla takes an absolute quantity. The value read before writing and the target are saved first, so that after a
 * lost reply the next try can tell whether the write arrived: at the target means done, at the start means write
 * again, anything else means someone changed it meanwhile and a person has to look.
 */
async function send(row) {
  const item = await one('SELECT i.*, p.salla_id FROM items i JOIN products p ON p.id = i.product_id WHERE i.id = $1', [row.item_id]);
  const current = await read(item);
  let { base_quantity: base, target_quantity: target } = row;
  if (target == null) {
    base = current;
    target = Math.max(0, current + row.delta);
    await query('UPDATE salla_outbox SET base_quantity = $2, target_quantity = $3 WHERE id = $1', [row.id, base, target]);
  } else if (current !== target && current !== base) {
    await query("UPDATE salla_outbox SET status = 'review', error = $2 WHERE id = $1", [row.id, `Salla shows ${current}, expected ${base} or ${target}`]);
    return;
  }
  if (current !== target) await write(item, target);
  const after = current === target ? current : await read(item);
  if (after !== target) throw new Error(`Salla still shows ${after} instead of ${target}`);
  await query("UPDATE salla_outbox SET status = 'done', done_at = now(), error = NULL, attempts = attempts + 1 WHERE id = $1", [row.id]);
  await query('UPDATE items SET salla_quantity = $2, salla_checked_at = now() WHERE id = $1', [row.item_id, target]);
  invalidate();
}

export async function processOutbox() {
  if (!await isConnected()) return;
  await withLock('salla-outbox', async () => {
    for (;;) {
      // Changes of one item go out in order: a later one waits while an earlier one is open.
      const row = await one(`SELECT * FROM salla_outbox o WHERE status = 'pending' AND next_attempt_at <= now()
        AND NOT EXISTS (SELECT 1 FROM salla_outbox e WHERE e.item_id = o.item_id AND e.id < o.id AND e.status IN ('pending','review')) ORDER BY id LIMIT 1`);
      if (!row) return;
      try { await send(row); } catch (err) {
        await query("UPDATE salla_outbox SET attempts = attempts + 1, error = $2, status = CASE WHEN attempts + 1 >= $3 THEN 'review' ELSE status END, next_attempt_at = now() + make_interval(secs => 30 * power(2, attempts)) WHERE id = $1", [row.id, err.message, MAX]);
        console.error(`[outbox] item ${row.item_id}: ${err.message}`);
      }
    }
  });
}
/** retry: apply the same change on top of whatever Salla shows now. cancel: leave Salla as it is. */
export const resolveOutbox = (id, action) => (action === 'retry'
  ? query("UPDATE salla_outbox SET status = 'pending', attempts = 0, base_quantity = NULL, target_quantity = NULL, next_attempt_at = now(), error = NULL WHERE id = $1 AND status = 'review'", [id])
  : query("UPDATE salla_outbox SET status = 'cancelled', done_at = now() WHERE id = $1 AND status IN ('review','pending')", [id]));
