import { one, rows } from '../db.js';
import { getSettings, getState } from '../lib/settings.js';
import { addDays, dayIn } from '../lib/time.js';
import { classify } from './classify.js';
import { computeMetrics } from './metrics.js';
import { stockTargets } from './restock.js';
import { pairKey, recoveryPlan } from './recovery.js';

const TTL = 60_000;
let cached, loading, version = 0;

/** Call after any write that changes stock, sales, costs or settings. */
export const invalidate = () => { version++; cached = undefined; };

export async function getDataset() {
  const settings = await getSettings();
  const today = dayIn(new Date(), settings.general.timezone);
  if (cached && cached.today === today && Date.now() - cached.at < TTL) return cached;
  loading ??= (async () => {
    const v = version;
    try {
      const data = await load(settings, today);
      if (v === version) cached = data;
      return data;
    } finally { loading = undefined; }
  })();
  return loading;
}

async function load(settings, today) {
  const tz = settings.general.timezone;
  const reserved = settings.inventory.reserved_statuses;
  const [items, sales, totals, out, conn, history, progress] = await Promise.all([
    rows(`
      SELECT i.*, p.name, p.salla_id, p.image_url, p.url, p.category, p.status, p.regular_price, p.salla_sold,
        to_char(p.listed_at AT TIME ZONE $1, 'YYYY-MM-DD') AS listed_day,
        to_char(p.created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS first_seen_day,
        to_char(i.restocked_at AT TIME ZONE $1, 'YYYY-MM-DD') AS restocked_day,
        to_char(i.last_received_at AT TIME ZONE $1, 'YYYY-MM-DD') AS last_received_day,
        si.supplier_id, si.purchase_price, si.moq AS supplier_item_moq, s.name AS supplier_name, s.lead_time_days AS supplier_lead_time, s.moq AS supplier_moq,
        COALESCE(res.units, 0)::int AS reserved, COALESCE(inc.units, 0)::int AS incoming, snap.avg_stock
      FROM items i
      JOIN products p ON p.id = i.product_id
      LEFT JOIN supplier_items si ON si.item_id = i.id AND si.preferred
      LEFT JOIN suppliers s ON s.id = si.supplier_id
      LEFT JOIN (SELECT oi.item_id, sum(oi.quantity) AS units FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status_slug = ANY($2) GROUP BY 1) res ON res.item_id = i.id
      LEFT JOIN (SELECT l.item_id, sum(l.quantity - l.received) AS units FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id WHERE po.status IN ('approved','partial') GROUP BY 1) inc ON inc.item_id = i.id
      LEFT JOIN (SELECT item_id, avg(greatest(available, 0))::float8 AS avg_stock FROM stock_snapshots WHERE day > $3::date - 90 GROUP BY 1 HAVING count(*) >= 7) snap ON snap.item_id = i.id
      WHERE i.is_active AND p.is_active`, [tz, reserved, today]),
    rows(`
      SELECT oi.item_id, to_char(o.created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS day, sum(oi.quantity)::int AS units, sum(oi.revenue)::float8 AS revenue,
        COALESCE(sum(oi.quantity * oi.unit_cost), 0)::float8 AS cost, COALESCE(sum(oi.quantity) FILTER (WHERE oi.unit_cost IS NULL), 0)::int AS uncosted
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.state = 'sale' AND oi.item_id IS NOT NULL AND o.created_at >= ($2::date - 182)::timestamp AT TIME ZONE $1
      GROUP BY 1, 2`, [tz, today]),
    rows(`
      SELECT oi.item_id, sum(oi.quantity)::int AS units, sum(oi.revenue)::float8 AS revenue, COALESCE(sum(oi.quantity * oi.unit_cost), 0)::float8 AS cost,
        COALESCE(sum(oi.quantity) FILTER (WHERE oi.unit_cost IS NULL), 0)::int AS uncosted,
        to_char(min(o.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS first_sale, to_char(max(o.created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS last_sale
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.state = 'sale' AND oi.item_id IS NOT NULL GROUP BY 1`, [tz]),
    rows('SELECT item_id, array_agg(day::text) AS days FROM stock_snapshots WHERE available <= 0 AND day > $1::date - 182 GROUP BY 1', [today]),
    one('SELECT status, store_name, currency, last_ok_at FROM salla_connection'),
    getState('history_start'),
    one(`SELECT count(*)::int AS orders, count(*) FILTER (WHERE items_synced_at IS NULL AND state <> 'void')::int AS waiting,
        count(*) FILTER (WHERE state = 'unmapped')::int AS unmapped, to_char(min(created_at) AT TIME ZONE $1, 'YYYY-MM-DD') AS first_day, max(synced_at) AS last_sync FROM orders`, [tz]),
  ]);

  const salesBy = Map.groupBy(sales, (s) => s.item_id);
  const totalBy = new Map(totals.map((t) => [t.item_id, t]));
  const outBy = new Map(out.map((o) => [o.item_id, o.days]));
  const historyStart = history ?? progress.first_day ?? null;
  const ctx = { today, historyStart, settings };

  const list = items.map((i) => {
    const t = totalBy.get(i.id);
    const m = computeMetrics({
      ...i, sales: salesBy.get(i.id) ?? [], outDays: outBy.get(i.id) ?? [],
      units_total: t?.units ?? 0, revenue_total: t ? Math.round(t.revenue * 100) / 100 : 0, cost_total: t?.cost ?? 0, uncosted_total: t?.uncosted ?? 0,
      first_sale: t?.first_sale, last_sale: t?.last_sale,
    }, ctx);
    Object.assign(m, classify(m, settings.classification), stockTargets(m, settings.restock));
    return m;
  });

  return {
    at: Date.now(), as_of: new Date().toISOString(), today, settings, items: list, byId: new Map(list.map((m) => [m.id, m])),
    currency: conn.currency || 'SAR',
    source: {
      connection: conn.status, store: conn.store_name, last_ok_at: conn.last_ok_at, last_order_sync: progress.last_sync,
      history_start: historyStart, orders: progress.orders, orders_waiting: progress.waiting, orders_unmapped: progress.unmapped, has_products: list.length > 0,
    },
  };
}

/** Recovery plans for all dead stock, or for the given items. */
export async function getRecovery(data, items = data.items.filter((m) => m.cls === 'dead')) {
  const pairs = new Map((await rows(`
    SELECT a.item_id AS a, b.item_id AS b, count(DISTINCT a.order_id)::int AS n
    FROM order_items a JOIN order_items b ON b.order_id = a.order_id AND a.item_id < b.item_id JOIN orders o ON o.id = a.order_id
    WHERE o.state = 'sale' GROUP BY 1, 2`)).map((r) => [pairKey(r.a, r.b), r.n]));
  const sellers = data.items.filter((m) => ['fast', 'normal'].includes(m.cls) && (m.unlimited || m.available > 0));
  return items.map((m) => recoveryPlan(m, { sellers, pairs, settings: data.settings }));
}

export async function getReceipts(data) {
  const list = await rows(`SELECT item_id, delta AS units, to_char(created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS day FROM stock_movements WHERE type = 'receipt' AND delta > 0 ORDER BY id DESC`,
    [data.settings.general.timezone]);
  return Map.groupBy(list, (r) => r.item_id);
}

/** Sales between two days, per item and in total. */
export async function salesBetween(from, to, tz) {
  return rows(`
    SELECT oi.item_id, max(oi.name) AS name, sum(oi.quantity)::int AS units, sum(oi.revenue)::float8 AS revenue,
      CASE WHEN bool_or(oi.unit_cost IS NULL) THEN NULL ELSE sum(oi.revenue - oi.quantity * oi.unit_cost)::float8 END AS profit,
      count(DISTINCT o.id)::int AS orders, to_char(max(o.created_at) AT TIME ZONE $3, 'YYYY-MM-DD') AS last_sale
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.state = 'sale' AND o.created_at >= $1::date::timestamp AT TIME ZONE $3 AND o.created_at < ($2::date + 1)::timestamp AT TIME ZONE $3
    GROUP BY oi.item_id, CASE WHEN oi.item_id IS NULL THEN oi.name END`, [from, to, tz]);
}

export async function salesSeries(unit, from, to, tz) {
  const step = { day: '1 day', week: '1 week', month: '1 month' }[unit];
  return rows(`
    WITH b AS (SELECT generate_series(date_trunc($1, $2::date::timestamp), $3::date::timestamp, $4::interval) AS t)
    SELECT to_char(b.t, 'YYYY-MM-DD') AS period, COALESCE(sum(oi.quantity), 0)::int AS units, COALESCE(sum(oi.revenue), 0)::float8 AS revenue, count(DISTINCT o.id)::int AS orders
    FROM b LEFT JOIN orders o ON o.state = 'sale' AND date_trunc($1, o.created_at AT TIME ZONE $5) = b.t LEFT JOIN order_items oi ON oi.order_id = o.id
    GROUP BY b.t ORDER BY b.t`, [unit, from, to, step, tz]);
}
export { addDays };
