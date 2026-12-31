import { one, query, rows, tx, withLock } from '../db.js';
import { invalidate } from '../engine/dataset.js';
import { bad, conflict } from '../lib/errors.js';
import { getSettings, getState, setState } from '../lib/settings.js';
import { addDays, dayIn } from '../lib/time.js';
import { applyOrder, move } from '../services/inventory.js';
import { refreshAlerts } from '../services/alerts.js';
import { sallaConfigured } from '../config.js';
import { SallaAuthError, SallaError, api, pages } from './client.js';
import { lineRevenue, mapOrder, mapOrderItem, mapProduct, orderState } from './mapper.js';

/** Applies a quantity read from Salla at `readAt`. */
async function setQuantity(c, itemId, m, mode, readAt, source) {
  const item = (await c.query('SELECT available, salla_checked_at FROM items WHERE id = $1 FOR UPDATE', [itemId])).rows[0];
  if (item.salla_checked_at && item.salla_checked_at > readAt) return; // something newer is already stored
  await c.query('UPDATE items SET salla_quantity = $2, salla_checked_at = $3 WHERE id = $1', [itemId, m.unlimited ? null : m.quantity, readAt]);
  if (m.unlimited) return;
  if (!(await c.query('SELECT 1 FROM stock_movements WHERE item_id = $1 LIMIT 1', [itemId])).rowCount) {
    await move(c, { itemId, type: 'opening', quantity: m.quantity, key: `opening:${itemId}`, source });
    return;
  }
  if (mode === 'app') return; // here the app owns the number; a difference is shown on the monitoring page
  // A change made here has not reached Salla yet, so its number is not the latest one.
  if ((await c.query("SELECT 1 FROM salla_outbox WHERE item_id = $1 AND status IN ('pending','review') LIMIT 1", [itemId])).rowCount) return;
  if (m.quantity !== item.available) await move(c, { itemId, type: 'salla_sync', quantity: m.quantity - item.available, source });
}

export async function saveProduct(raw, readAt, source = 'salla_sync') {
  const settings = await getSettings();
  const { product: p, items } = mapProduct(raw, settings.general.timezone);
  await tx(async (c) => {
    const { rows: [{ id }] } = await c.query(`INSERT INTO products (salla_id, name, image_url, url, status, category, categories, regular_price, salla_sold, listed_at, synced_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()) ON CONFLICT (salla_id) DO UPDATE SET name=$2, image_url=$3, url=$4, status=$5, category=$6, categories=$7, regular_price=$8, salla_sold=$9,
        listed_at = COALESCE($10, products.listed_at), is_active = true, synced_at = now(), updated_at = now() RETURNING id`,
    [p.salla_id, p.name, p.image_url, p.url, p.status, p.category, p.categories, p.regular_price, p.salla_sold, p.listed_at]);
    const kept = [];
    for (const m of items) {
      const found = (await c.query('SELECT id FROM items WHERE product_id = $1 AND salla_variant_id IS NOT DISTINCT FROM $2::bigint FOR UPDATE', [id, m.variant_id])).rows[0];
      const values = [m.variant_name, m.sku, m.barcode, m.price, m.cost, m.unlimited];
      const itemId = found?.id ?? (await c.query("INSERT INTO items (product_id, salla_variant_id, variant_name, sku, barcode, price, cost, cost_source, unlimited) VALUES ($1,$2,$3,$4,$5,$6,$7::numeric, CASE WHEN $7::numeric IS NULL THEN NULL ELSE 'salla' END,$8) RETURNING id", [id, m.variant_id, ...values])).rows[0].id;
      // A cost entered, imported or received here is newer knowledge than the one in Salla and is kept.
      if (found) await c.query(`UPDATE items SET variant_name=$2, sku=$3, barcode=$4, price=$5, unlimited=$7, is_active=true, updated_at=now(),
        cost = CASE WHEN cost_source IS NULL OR cost_source = 'salla' THEN $6::numeric ELSE cost END,
        cost_source = CASE WHEN cost_source IS NULL OR cost_source = 'salla' THEN CASE WHEN $6::numeric IS NULL THEN NULL ELSE 'salla' END ELSE cost_source END WHERE id=$1`, [itemId, ...values]);
      await setQuantity(c, itemId, m, settings.inventory.mode, readAt, source);
      kept.push(itemId);
    }
    await c.query('UPDATE items SET is_active = false WHERE product_id = $1 AND NOT (id = ANY($2))', [id, kept]);
  });
  invalidate();
}

export async function syncProducts() {
  const started = new Date();
  let count = 0, expected = null;
  for (let page = 1; ; page++) {
    const readAt = new Date();
    const json = await api('GET', '/products', { query: { page, per_page: 50 } });
    for (const p of json.data ?? []) { await saveProduct(p, readAt); count++; }
    expected = json.pagination?.total ?? expected;
    if (!json.data?.length || page >= (json.pagination?.totalPages ?? page + (json.data.length < 50 ? 0 : 1))) break;
  }
  // Only a complete list proves that a product is gone.
  let removed = 0;
  if (count > 0 && expected != null && count >= expected) {
    removed = (await query('UPDATE products SET is_active = false WHERE salla_id IS NOT NULL AND is_active AND synced_at < $1', [started])).rowCount;
  }
  if (!await getState('stock_baseline_at')) await setState('stock_baseline_at', started.toISOString());
  await relink();
  invalidate();
  return { products: count, removed };
}

/** Links order lines that arrived before their product did. */
const relink = async () => {
  const lines = await rows('SELECT DISTINCT salla_product_id, salla_variant_id, sku, name FROM order_items WHERE item_id IS NULL AND quantity > 0');
  for (const l of lines) {
    const item = await findItem({ query }, l);
    if (item) await query(`UPDATE order_items SET item_id = $1, unit_cost = COALESCE(unit_cost, $2) WHERE item_id IS NULL AND salla_product_id IS NOT DISTINCT FROM $3::bigint
      AND salla_variant_id IS NOT DISTINCT FROM $4::bigint AND sku IS NOT DISTINCT FROM $5 AND name IS NOT DISTINCT FROM $6`, [item.id, item.cost, l.salla_product_id, l.salla_variant_id, l.sku, l.name]);
  }
};

async function findItem(c, l) {
  if (l.salla_variant_id) {
    const v = (await c.query('SELECT id, cost FROM items WHERE salla_variant_id = $1', [l.salla_variant_id])).rows[0];
    if (v) return v;
  }
  if (l.salla_product_id) {
    const list = (await c.query('SELECT i.id, i.cost, i.sku FROM items i JOIN products p ON p.id = i.product_id WHERE p.salla_id = $1 AND i.is_active', [l.salla_product_id])).rows;
    if (list.length === 1) return list[0];
    const same = list.filter((i) => l.sku && i.sku === l.sku);
    if (same.length === 1) return same[0];
    if (list.length) return null;
  }
  // Only a single match counts. An uncertain line stays unlinked and is listed on the integration page.
  const by = l.sku ? (await c.query('SELECT i.id, i.cost, i.variant_name, p.name FROM items i JOIN products p ON p.id = i.product_id WHERE i.sku = $1 AND i.is_active AND p.is_active', [l.sku])).rows : [];
  if (by.length === 1) return by[0];
  const named = by.length ? by.filter((i) => i.name === l.name)
    : l.name ? (await c.query('SELECT i.id, i.cost, i.variant_name, i.product_id FROM items i JOIN products p ON p.id = i.product_id WHERE p.name = $1 AND i.is_active AND p.is_active', [l.name])).rows : [];
  if (named.length === 1) return named[0];
  const exact = named.filter((i) => l.options && i.variant_name === l.options);
  return exact.length === 1 ? exact[0] : null;
}

/** Saves the order header from a list or detail row. `items_synced_at` stays empty until its lines are read. */
async function saveHeader(c, o) {
  await c.query(`INSERT INTO orders (id, reference_id, status_slug, status_name, state, currency, exchange_rate, total, product_total, refund_amount, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO UPDATE SET status_slug=$3, status_name=$4, state=$5, currency=$6, exchange_rate=$7, total=$8, product_total=$9, refund_amount=$10, synced_at=now(),
      status_changed_at = CASE WHEN orders.status_slug IS DISTINCT FROM $3 THEN now() ELSE orders.status_changed_at END`,
  [o.id, o.reference_id, o.status_slug, o.status_name, o.state, o.currency, o.exchange_rate, o.total, o.product_total, o.refund_amount, o.created_at]);
}

/** Reads one order with its lines, then applies its effect on stock. Safe to repeat. */
export async function syncOrder(id) {
  const [detail, list, settings, conn] = [await api('GET', `/orders/${id}`), await orderLines(id), await getSettings(), await one('SELECT currency FROM salla_connection')];
  const order = mapOrder(detail.data, settings, conn.currency);
  const lines = list.map(mapOrderItem);
  if (!order.created_at) throw new SallaError(`order ${id}: no date in the reply`);
  const revenue = lineRevenue(order, lines);
  const touched = await tx(async (c) => {
    await c.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [id]);
    await saveHeader(c, order);
    for (const [n, l] of lines.entries()) {
      const item = await findItem(c, l);
      await c.query(`INSERT INTO order_items (id, order_id, item_id, salla_product_id, salla_variant_id, sku, name, quantity, revenue, unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO UPDATE SET item_id = COALESCE(order_items.item_id, $3), quantity = $8, revenue = $9, unit_cost = COALESCE(order_items.unit_cost, $10)`,
      [l.id, id, item?.id ?? null, l.salla_product_id, l.salla_variant_id, l.sku, l.name, l.quantity, revenue[n], item?.cost ?? null]);
    }
    // A line removed from the order gives its units back before it goes.
    await c.query('UPDATE order_items SET quantity = 0, revenue = 0 WHERE order_id = $1 AND NOT (id = ANY($2))', [id, lines.map((l) => l.id)]);
    await c.query('UPDATE orders SET items_synced_at = now() WHERE id = $1', [id]);
    return applyOrder(c, id);
  });
  invalidate();
  return touched;
}
async function orderLines(id) {
  const out = [];
  for await (const { list } of pages('/orders/items', { order_id: id })) out.push(...list);
  return out;
}

export async function orderDeleted(id) {
  const settings = await getSettings();
  await tx(async (c) => {
    const { rowCount } = await c.query("UPDATE orders SET status_slug = 'deleted', state = $2, status_changed_at = now(), synced_at = now() WHERE id = $1", [id, orderState('deleted', settings.sales)]);
    if (rowCount) await applyOrder(c, id);
  });
  invalidate();
}

/** Lists orders created since `from` and marks the new and changed ones for reading. Does not rely on sort order. */
async function scanOrders(from) {
  const [settings, conn] = [await getSettings(), await one('SELECT currency FROM salla_connection')];
  const to = addDays(dayIn(new Date(), settings.general.timezone), 1);
  let seen = 0, changed = 0;
  for await (const { list } of pages('/orders', { from_date: from, to_date: to })) {
    const known = new Map((await rows('SELECT id, status_slug, total, items_synced_at FROM orders WHERE id = ANY($1)', [list.map((o) => o.id)])).map((o) => [o.id, o]));
    for (const raw of list) {
      seen++;
      const o = mapOrder(raw, settings, conn.currency), old = known.get(o.id);
      if (!o.created_at) continue;
      if (!old) await query(`INSERT INTO orders (id, reference_id, status_slug, status_name, state, currency, exchange_rate, total, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`, [o.id, o.reference_id, o.status_slug, o.status_name, o.state, o.currency, o.exchange_rate, o.total, o.created_at]);
      else if (old.status_slug !== o.status_slug || old.total !== o.total) await query('UPDATE orders SET items_synced_at = NULL WHERE id = $1', [o.id]);
      else continue;
      changed++;
    }
  }
  return { orders_seen: seen, orders_changed: changed };
}

/** Reads the lines of marked orders, newest first. A stopped run goes on where it was. */
async function readOrders(deadline) {
  let read = 0;
  const failed = [];
  for (;;) {
    const list = await rows('SELECT id FROM orders WHERE items_synced_at IS NULL AND NOT (id = ANY($1)) ORDER BY created_at DESC LIMIT 25', [failed]);
    if (!list.length || Date.now() > deadline) break;
    for (const { id } of list) {
      try { await syncOrder(id); read++; } catch (err) {
        if (err instanceof SallaAuthError || !(err instanceof SallaError) || !err.status || err.status >= 500 || err.status === 429) throw err;
        failed.push(id);
      }
    }
  }
  return { orders_read: read, ...(failed.length ? { orders_failed: failed } : {}) };
}

const LOCK = 'salla-sync';
/** type: products | orders | full. Returns null when another run is active. */
export async function runSync(type, { trigger = 'schedule', userId = null } = {}) {
  return (await withLock(LOCK, async () => {
    await query("UPDATE sync_runs SET status = 'failed', error = 'interrupted', finished_at = now() WHERE status = 'running'");
    const run = await one('INSERT INTO sync_runs (type, trigger, user_id) VALUES ($1,$2,$3) RETURNING id', [type, trigger, userId]);
    const stats = {};
    try {
      const settings = await getSettings();
      const today = dayIn(new Date(), settings.general.timezone);
      // Products first: order lines need them, and their quantities are the opening balance.
      if (type !== 'orders' || !await getState('stock_baseline_at')) Object.assign(stats, await syncProducts());
      if (type !== 'products') {
        const wanted = addDays(today, -settings.sync.history_days), start = await getState('history_start');
        const first = !start || start > wanted;
        Object.assign(stats, await scanOrders(first ? wanted : addDays(today, type === 'full' ? -120 : -45)));
        if (first) await setState('history_start', wanted);
        Object.assign(stats, await readOrders(Date.now() + 50 * 60_000));
        // In "salla" mode sold stock is only visible once the quantities are read again.
        if (type === 'orders' && stats.orders_read && settings.inventory.mode === 'salla') Object.assign(stats, await syncProducts());
      }
      await query("UPDATE sync_runs SET status = 'success', stats = $2, finished_at = now() WHERE id = $1", [run.id, JSON.stringify(stats)]);
      await query("UPDATE salla_connection SET status = 'connected', last_ok_at = now(), last_error = NULL WHERE access_token_enc IS NOT NULL");
      await refreshAlerts().catch((err) => console.error('[alerts]', err.message));
      return { id: run.id, status: 'success', stats };
    } catch (err) {
      await query("UPDATE sync_runs SET status = 'failed', stats = $2, error = $3, finished_at = now() WHERE id = $1", [run.id, JSON.stringify(stats), err.message]);
      await query('UPDATE salla_connection SET last_error = $1 WHERE access_token_enc IS NOT NULL', [err.message]);
      console.error('[sync]', err.message);
      return { id: run.id, status: 'failed', error: err.message };
    } finally { invalidate(); }
  })) ?? null;
}

export const isConnected = async () => sallaConfigured() && Boolean(await one('SELECT 1 FROM salla_connection WHERE access_token_enc IS NOT NULL'));

/** Starts a run without making the browser wait for it. */
export async function startSync(type, userId) {
  if (!['products', 'orders', 'full'].includes(type)) throw bad('invalid_request');
  if (!sallaConfigured()) throw bad('salla_not_configured');
  if (!await isConnected()) throw conflict('salla_not_connected');
  if (await one("SELECT 1 FROM sync_runs WHERE status = 'running' AND started_at > now() - interval '1 hour'")) throw conflict('sync_running');
  runSync(type, { trigger: 'manual', userId }).catch((err) => console.error('[sync]', err));
}

export async function syncStatus() {
  const [conn, runs, events, eventCounts, outbox, waiting, unmapped, unlinked, last, settings] = await Promise.all([
    one('SELECT merchant_id, store_name, store_domain, currency, status, last_error, last_ok_at, connected_at, token_expires_at FROM salla_connection'),
    rows('SELECT r.*, u.name AS user_name FROM sync_runs r LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT 20'),
    rows("SELECT id, event, entity_id, status, attempts, error, received_at, processed_at FROM webhook_events ORDER BY (status = 'failed') DESC, id DESC LIMIT 30"),
    rows("SELECT status, count(*)::int AS count FROM webhook_events WHERE received_at > now() - interval '7 days' GROUP BY status"),
    rows("SELECT o.*, p.name, i.variant_name AS variant, i.sku, i.salla_quantity, i.available FROM salla_outbox o JOIN items i ON i.id = o.item_id JOIN products p ON p.id = i.product_id WHERE o.status IN ('pending','review') ORDER BY o.status DESC, o.id LIMIT 100"),
    one('SELECT count(*)::int AS n FROM orders WHERE items_synced_at IS NULL'),
    rows("SELECT status_slug, max(status_name) AS name, count(*)::int AS count FROM orders WHERE state = 'unmapped' GROUP BY 1"),
    one('SELECT count(*)::int AS n FROM order_items WHERE item_id IS NULL AND quantity > 0'),
    rows("SELECT DISTINCT ON (type) type, finished_at, stats FROM sync_runs WHERE status = 'success' ORDER BY type, id DESC"),
    getSettings(),
  ]);
  const mismatches = settings.inventory.mode === 'app' ? await rows(`SELECT i.id, p.name, i.variant_name AS variant, i.sku, i.available, i.salla_quantity FROM items i JOIN products p ON p.id = i.product_id
    WHERE i.is_active AND NOT i.unlimited AND i.salla_quantity IS NOT NULL AND i.salla_quantity <> i.available AND NOT EXISTS (SELECT 1 FROM salla_outbox o WHERE o.item_id = i.id AND o.status = 'pending') ORDER BY p.name LIMIT 100`) : [];
  return { connection: conn, configured: sallaConfigured(), mode: settings.inventory.mode, interval_minutes: settings.sync.interval_minutes, history_start: await getState('history_start'), runs, last_success: last, events, event_counts: eventCounts, outbox, orders_waiting: waiting.n, unmapped, unlinked_lines: unlinked.n, mismatches };
}
