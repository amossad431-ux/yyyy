import { config } from '../config.js';
import { one, query, rows, withLock } from '../db.js';
import { hmacSha256, safeEqual, sha256 } from '../lib/crypto.js';
import { SallaError, api, disconnect, saveTokens } from './client.js';
import { isConnected, orderDeleted, saveProduct, syncOrder } from './sync.js';
import { queueRefresh } from '../jobs/refresh.js';

/** Checks that Salla sent this body: HMAC signature, or the shared token when the app uses that strategy. */
export function verify(raw, headers) {
  const secret = config.salla.webhookSecret;
  if (!secret) return false;
  const signature = headers['x-salla-signature'];
  if (signature) return safeEqual(String(signature), hmacSha256(secret, raw));
  if (String(headers['x-salla-security-strategy'] ?? '').toLowerCase() !== 'token') return false;
  return safeEqual(String(headers.authorization ?? '').replace(/^Bearer\s+/i, ''), secret);
}

/** Stores the event and returns at once. The work happens in processEvents. Only ids are kept, no customer data. */
export async function receive(raw, headers) {
  if (!verify(raw, headers)) return { status: 401, error: 'bad_signature' };
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return { status: 400, error: 'bad_json' }; }
  const { event, merchant, data } = body;
  if (typeof event !== 'string') return { status: 400, error: 'bad_event' };
  const conn = await one('SELECT merchant_id FROM salla_connection');
  const expected = config.salla.merchantId || conn.merchant_id;
  if (expected && Number(merchant) !== Number(expected)) return { status: 200, ignored: 'other_store' };
  if (event === 'app.store.authorize') {
    // Easy mode sends the tokens in this event. They are used at once and never written to the event log.
    if (!config.salla.merchantId && !conn.merchant_id) return { status: 409, error: 'set SALLA_MERCHANT_ID first' };
    await saveTokens(data);
  }
  const entity = Number(event.startsWith('order.') ? data?.order?.id ?? data?.id : data?.id) || null;
  await query('INSERT INTO webhook_events (event, entity_id, dedupe_key, status, processed_at) VALUES ($1,$2,$3,$4, CASE WHEN $4 = \'done\' THEN now() END) ON CONFLICT (dedupe_key) DO NOTHING',
    [event.slice(0, 80), entity, sha256(raw), event === 'app.store.authorize' ? 'done' : 'pending']);
  return { status: 200 };
}

async function handle(e) {
  if (e.event === 'app.uninstalled') { await disconnect(); return 'done'; }
  if (!e.entity_id) return 'ignored';
  if (e.event === 'order.deleted') { await orderDeleted(e.entity_id); return 'done'; }
  if (e.event.startsWith('order.')) {
    await syncOrder(e.entity_id);
    // The new quantity in Salla is part of the same event, so read it now instead of at the next full sync.
    const products = await rows('SELECT DISTINCT p.salla_id FROM order_items o JOIN items i ON i.id = o.item_id JOIN products p ON p.id = i.product_id WHERE o.order_id = $1 AND p.salla_id IS NOT NULL', [e.entity_id]);
    for (const p of products) await readProduct(p.salla_id);
    return 'done';
  }
  if (e.event === 'product.deleted') { await query('UPDATE products SET is_active = false, updated_at = now() WHERE salla_id = $1', [e.entity_id]); return 'done'; }
  if (e.event.startsWith('product.')) { await readProduct(e.entity_id); return 'done'; }
  return 'ignored';
}
async function readProduct(id) {
  const readAt = new Date();
  await saveProduct((await api('GET', `/products/${id}`)).data, readAt, 'salla_webhook');
}

const MAX = 8;
export async function processEvents() {
  if (!await isConnected()) return;
  await withLock('salla-events', async () => {
    let done = 0;
    for (;;) {
      const e = await one("SELECT * FROM webhook_events WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY id LIMIT 1");
      if (!e) break;
      try {
        await query('UPDATE webhook_events SET status = $2, attempts = attempts + 1, error = NULL, processed_at = now() WHERE id = $1', [e.id, await handle(e)]);
        done++;
      } catch (err) {
        const last = e.attempts + 1 >= MAX || (err instanceof SallaError && err.status === 404);
        await query("UPDATE webhook_events SET status = $2, attempts = attempts + 1, error = $3, next_attempt_at = now() + make_interval(secs => 30 * power(2, attempts)) WHERE id = $1", [e.id, last ? 'failed' : 'pending', err.message]);
        console.error(`[webhook] ${e.event} ${e.entity_id}: ${err.message}`);
      }
    }
    if (done) queueRefresh();
  });
}
export const retryEvent = (id) => query("UPDATE webhook_events SET status = 'pending', attempts = 0, next_attempt_at = now(), error = NULL WHERE id = $1 AND status = 'failed'", [id]);
