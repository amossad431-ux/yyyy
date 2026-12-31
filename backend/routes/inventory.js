import { Router } from 'express';
import { one, query, rows, tx } from '../db.js';
import { getDataset, getReceipts, getRecovery, invalidate, salesBetween, salesSeries } from '../engine/dataset.js';
import { aging, isLow, scenarios } from '../engine/finance.js';
import { evaluateAlert, priorityRank } from '../engine/alerts.js';
import { round } from '../engine/metrics.js';
import { HORIZONS, planRestock, restockItem } from '../engine/restock.js';
import { audit } from '../lib/audit.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { addDays, daysBetween, isDay } from '../lib/time.js';
import { allow } from '../middleware/auth.js';
import { refreshAlerts } from '../services/alerts.js';
import { move, queuePush } from '../services/inventory.js';
import { overview } from '../services/reports.js';

export const router = Router();
const meta = (data) => ({ as_of: data.as_of, today: data.today, currency: data.currency, source: data.source });
const itemOf = (data, id) => data.byId.get(Number(id)) ?? (() => { throw notFound(); })();
const reviewed = (row) => { if (!row) throw conflict('already_reviewed'); return row; };

router.get('/overview', async (_req, res) => {
  const { data, plans, summary, actions } = await overview();
  const yesterday = await salesBetween(addDays(data.today, -1), addDays(data.today, -1), data.settings.general.timezone);
  res.json({
    ...meta(data), summary, actions, restock: Object.fromEntries(HORIZONS.map((h) => [h, plans[h].totals])),
    yesterday: { units: yesterday.reduce((n, r) => n + r.units, 0), revenue: round(yesterday.reduce((n, r) => n + r.revenue, 0)) },
    top: data.items.filter((m) => m.units_30 > 0).sort((a, b) => b.units_30 - a.units_30).slice(0, 8).map((m) => ({ id: m.id, name: m.name, variant: m.variant, units_30: m.units_30, revenue_30: m.revenue_30 })),
    aging: aging(data.items, await getReceipts(data), data.today).map(({ items, ...b }) => b),
  });
});

router.get('/charts', async (req, res) => {
  const { settings: { general: { timezone: tz } }, today } = await getDataset();
  const span = { day: 29, week: 83, month: 364 }[req.query.unit] ?? 29;
  const unit = ['week', 'month'].includes(req.query.unit) ? req.query.unit : 'day';
  const [sales, value, movement] = await Promise.all([
    salesSeries(unit, addDays(today, -span), today, tz),
    rows('SELECT day, sum(available * cost)::float8 AS cost, sum(greatest(available, 0))::int AS units FROM stock_snapshots WHERE day > $1::date - 90 GROUP BY day ORDER BY day', [today]),
    rows(`SELECT to_char(created_at AT TIME ZONE $1, 'YYYY-MM-DD') AS day, COALESCE(sum(delta) FILTER (WHERE delta > 0), 0)::int AS units_in, COALESCE(-sum(delta) FILTER (WHERE delta < 0), 0)::int AS units_out
      FROM stock_movements WHERE type <> 'opening' AND created_at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`, [tz]),
  ]);
  res.json({ unit, sales, value, movement });
});

router.get('/items', async (_req, res) => {
  const data = await getDataset();
  res.json({ ...meta(data), items: data.items.map((m) => ({ ...m, low: isLow(m, data.settings), restock: restockItem(m, 30, data.settings.restock, data.today).quantity })) });
});

router.get('/items/:id', async (req, res) => {
  const data = await getDataset();
  const item = itemOf(data, req.params.id);
  const tz = data.settings.general.timezone;
  const [series, movements, suppliers, own] = await Promise.all([
    rows(`WITH b AS (SELECT generate_series(date_trunc('week', $2::date::timestamp - interval '12 weeks'), $2::date::timestamp, '1 week') AS t)
      SELECT to_char(b.t, 'YYYY-MM-DD') AS period, COALESCE(sum(x.quantity), 0)::int AS units FROM b
      LEFT JOIN (SELECT oi.quantity, date_trunc('week', o.created_at AT TIME ZONE $3) AS w FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.item_id = $1 AND o.state = 'sale') x ON x.w = b.t GROUP BY b.t ORDER BY b.t`, [item.id, data.today, tz]),
    rows('SELECT m.id, m.type, m.quantity, m.delta, m.balance_after, m.ref_type, m.ref_id, m.reason, m.source, m.created_at, u.name AS user_name FROM stock_movements m LEFT JOIN users u ON u.id = m.user_id WHERE m.item_id = $1 ORDER BY m.id DESC LIMIT 30', [item.id]),
    rows('SELECT s.id, s.name, si.purchase_price, si.moq, si.preferred FROM supplier_items si JOIN suppliers s ON s.id = si.supplier_id WHERE si.item_id = $1 ORDER BY si.preferred DESC, s.name', [item.id]),
    one('SELECT min_stock, safety_stock, lead_time_days, moq, do_not_restock, cost, cost_source FROM items WHERE id = $1', [item.id]),
  ]);
  const [recovery] = item.cls === 'dead' || item.cls === 'slow' ? await getRecovery(data, [item]) : [];
  res.json({ ...meta(data), item, own, series, movements, suppliers, alert: evaluateAlert(item), restock: HORIZONS.map((h) => ({ ...restockItem(item, h, data.settings.restock, data.today), item: undefined })), recovery: recovery ? { ...recovery, item: undefined } : null });
});

router.put('/items/:id', allow('items.edit'), async (req, res) => {
  const id = Number(req.params.id), b = req.body, set = {};
  for (const k of ['min_stock', 'safety_stock', 'lead_time_days', 'moq']) {
    if (!(k in b)) continue;
    const v = b[k] === '' || b[k] == null ? null : Number(b[k]);
    if (v != null && (!Number.isInteger(v) || v < 0 || v > 1e6)) throw bad('invalid_number', { field: k });
    set[k] = v;
  }
  if ('do_not_restock' in b) set.do_not_restock = b.do_not_restock === true;
  if ('cost' in b) {
    if (!req.can('finance.view')) throw forbidden();
    const v = b.cost === '' || b.cost == null ? null : Number(b.cost);
    if (v != null && !(v >= 0 && v < 1e9)) throw bad('invalid_number', { field: 'cost' });
    set.cost = v;
    set.cost_source = v == null ? null : 'manual';
  }
  await tx(async (c) => {
    const before = (await c.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw notFound();
    if (set.cost === before.cost) { delete set.cost; delete set.cost_source; }
    const keys = Object.keys(set);
    if (keys.length) await c.query(`UPDATE items SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...Object.values(set)]);
    if ('supplier_id' in b) {
      await c.query('UPDATE supplier_items SET preferred = false WHERE item_id = $1', [id]);
      if (b.supplier_id) {
        if (!(await c.query('SELECT 1 FROM suppliers WHERE id = $1', [b.supplier_id])).rowCount) throw bad('supplier_required');
        const price = b.purchase_price === '' || b.purchase_price == null || !req.can('finance.view') ? null : Number(b.purchase_price);
        if (price != null && !(price >= 0 && price < 1e9)) throw bad('invalid_number', { field: 'purchase_price' });
        await c.query(`INSERT INTO supplier_items (supplier_id, item_id, purchase_price, preferred) VALUES ($1,$2,$3,true)
          ON CONFLICT (supplier_id, item_id) DO UPDATE SET preferred = true, purchase_price = COALESCE($3, supplier_items.purchase_price)`, [b.supplier_id, id, price]);
      }
    }
    await audit(req, 'item.update', 'item', id, { before: Object.fromEntries(keys.map((k) => [k, before[k]])), after: set }, c);
  });
  invalidate();
  res.json({ ok: true });
});

// ---- ledger and stock adjustments ----
router.get('/movements', async (req, res) => {
  const { item_id: item, type, before } = req.query;
  res.json(await rows(`SELECT m.id, m.item_id, m.type, m.quantity, m.delta, m.balance_after, m.ref_type, m.ref_id, m.reason, m.source, m.created_at, p.name, i.variant_name AS variant, i.sku, u.name AS user_name
    FROM stock_movements m JOIN items i ON i.id = m.item_id JOIN products p ON p.id = i.product_id LEFT JOIN users u ON u.id = m.user_id
    WHERE ($1::bigint IS NULL OR m.item_id = $1) AND ($2::text IS NULL OR m.type = $2) AND ($3::bigint IS NULL OR m.id < $3) ORDER BY m.id DESC LIMIT 100`, [Number(item) || null, type || null, Number(before) || null]));
});

const REQUESTS = `SELECT r.*, p.name, i.variant_name AS variant, i.sku, i.available, p.image_url AS image, u.name AS requested_by_name, v.name AS reviewed_by_name
  FROM stock_requests r JOIN items i ON i.id = r.item_id JOIN products p ON p.id = i.product_id LEFT JOIN users u ON u.id = r.requested_by LEFT JOIN users v ON v.id = r.reviewed_by`;
router.get('/stock-requests', async (_req, res) => res.json(await rows(`${REQUESTS} ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 200`)));

const adjust = async (c, req, r, key) => {
  await move(c, { itemId: r.item_id, type: 'adjustment', quantity: r.delta, key, refType: 'stock_request', refId: r.id, reason: r.reason, source: 'manual', userId: req.user.id });
  await queuePush(c, r.item_id, r.delta);
};

router.post('/stock-requests', allow('inventory.request'), async (req, res) => {
  const { inventory } = await getSettings();
  const delta = Number(req.body.delta), reason = String(req.body.reason ?? '').trim().slice(0, 300);
  if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 1e6) throw bad('invalid_number', { field: 'delta' });
  if (!reason) throw bad('reason_required');
  const row = await tx(async (c) => {
    const item = (await c.query('SELECT unlimited FROM items WHERE id = $1 AND is_active FOR UPDATE', [Number(req.body.item_id)])).rows[0];
    if (!item) throw notFound();
    if (item.unlimited) throw bad('item_unlimited');
    // Small corrections by someone who may approve them are applied at once. Large ones always take a second step.
    const direct = req.can('inventory.approve') && Math.abs(delta) <= inventory.adjustment_approval_units;
    const r = (await c.query(`INSERT INTO stock_requests (item_id, delta, reason, requested_by, status, reviewed_by, reviewed_at) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $5 = 'approved' THEN now() END) RETURNING *`,
      [Number(req.body.item_id), delta, reason, req.user.id, direct ? 'approved' : 'pending', direct ? req.user.id : null])).rows[0];
    if (direct) await adjust(c, req, r, `request:${r.id}`);
    await audit(req, direct ? 'stock.adjust' : 'stock.request', 'item', r.item_id, { delta, reason }, c);
    return r;
  });
  res.status(201).json(row);
});

router.post('/stock-requests/:id/:action', allow('inventory.approve'), async (req, res) => {
  const status = { approve: 'approved', reject: 'rejected' }[req.params.action];
  if (!status) throw notFound();
  res.json(await tx(async (c) => {
    const old = (await c.query('SELECT requested_by FROM stock_requests WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!old) throw notFound();
    if (status === 'approved' && old.requested_by === req.user.id && req.user.role !== 'owner') throw conflict('own_approval');
    const r = reviewed((await c.query("UPDATE stock_requests SET status = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1 AND status = 'pending' RETURNING *", [req.params.id, status, req.user.id])).rows[0]);
    if (status === 'approved') await adjust(c, req, r, `request:${r.id}`);
    await audit(req, `stock.${req.params.action}`, 'item', r.item_id, { delta: r.delta, request: r.id }, c);
    return r;
  }));
});

// ---- planning ----
router.get('/restock', async (req, res) => {
  const data = await getDataset();
  const days = HORIZONS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const budget = req.query.budget != null && req.query.budget !== '' ? Number(req.query.budget) : data.settings.restock.monthly_budget;
  if (!(budget >= 0 && budget <= 1e9)) throw bad('invalid_number', { field: 'budget' });
  const plan = planRestock(data.items, days, data.settings, data.today, budget);
  res.json({ ...meta(data), ...plan, skip: plan.skip.filter((r) => r.decision !== 'not_tracked') });
});

router.get('/dead-stock', async (_req, res) => {
  const data = await getDataset();
  const plans = (await getRecovery(data)).sort((a, b) => (b.invested ?? 0) - (a.invested ?? 0));
  res.json({ ...meta(data), plans, scenarios: scenarios(plans, data.settings), limits: { dead: [data.settings.classification.dead_days_1, data.settings.classification.dead_days_2, data.settings.classification.dead_days_3] } });
});

const PLANS = `SELECT r.*, p.name, i.variant_name AS variant, i.sku, i.price AS current_price, p.image_url AS image, u.name AS requested_by_name, v.name AS reviewed_by_name
  FROM recovery_plans r JOIN items i ON i.id = r.item_id JOIN products p ON p.id = i.product_id LEFT JOIN users u ON u.id = r.requested_by LEFT JOIN users v ON v.id = r.reviewed_by`;
router.get('/recovery', async (_req, res) => res.json(await rows(`${PLANS} ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 200`)));

router.post('/recovery', allow('recovery.request'), async (req, res) => {
  const data = await getDataset();
  const item = itemOf(data, req.body.item_id);
  const { strategy, details = {} } = req.body;
  if (!['discount', 'bundle', 'cross_sell', 'campaign', 'liquidation'].includes(strategy)) throw bad('invalid_request');
  const price = req.body.price == null || req.body.price === '' ? null : Number(req.body.price), units = Number(req.body.units);
  if (price != null && !(price >= 0 && price < 1e9)) throw bad('invalid_number', { field: 'price' });
  if (price == null && strategy !== 'cross_sell') throw bad('invalid_number', { field: 'price' });
  if (!Number.isInteger(units) || units < 1 || units > Math.max(item.available, 1)) throw bad('invalid_number', { field: 'units' });
  let cost = item.cost;
  const mate = strategy === 'bundle' ? itemOf(data, details.with) : null;
  if (mate) cost = cost == null || mate.cost == null ? null : cost + mate.cost;
  const loss = price != null && cost != null && price < cost ? round((cost - price) * units) : 0;
  // Selling under cost is only accepted once the person has seen the loss, and it still waits for approval.
  if (loss > 0 && req.body.confirm_loss !== true) throw conflict('loss_not_confirmed', { loss });
  const direct = loss === 0 && cost != null && req.can('recovery.approve');
  const row = await one(`INSERT INTO recovery_plans (item_id, strategy, price, units, loss, details, status, requested_by, reviewed_by, reviewed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $7 = 'approved' THEN now() END) RETURNING *`,
    [item.id, strategy, price, units, loss, JSON.stringify(mate ? { with: mate.id, with_name: [mate.name, mate.variant].filter(Boolean).join(' - ') } : { type: String(details.type ?? '').slice(0, 40) || undefined }), direct ? 'approved' : 'pending', req.user.id, direct ? req.user.id : null]);
  await audit(req, 'recovery.request', 'item', item.id, { strategy, price, units, loss });
  res.status(201).json(row);
});

router.post('/recovery/:id/:action', allow('recovery.approve'), async (req, res) => {
  const status = { approve: 'approved', reject: 'rejected' }[req.params.action];
  if (!status) throw notFound();
  const old = await one('SELECT * FROM recovery_plans WHERE id = $1', [req.params.id]);
  if (!old) throw notFound();
  if (status === 'approved' && old.loss > 0) {
    if (req.user.role !== 'owner') throw conflict('loss_owner_only');
    if (req.body.confirm_loss !== true) throw conflict('loss_not_confirmed', { loss: old.loss });
  }
  const row = reviewed(await one("UPDATE recovery_plans SET status = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1 AND status = 'pending' RETURNING *", [old.id, status, req.user.id]));
  await audit(req, `recovery.${req.params.action}`, 'item', row.item_id, { strategy: row.strategy, price: row.price, loss: row.loss });
  res.json(row);
});

// ---- analysis ----
router.get('/analytics', async (req, res) => {
  const data = await getDataset();
  const to = req.query.to && isDay(req.query.to) ? req.query.to : data.today;
  const from = req.query.from && isDay(req.query.from) ? req.query.from : addDays(to, -29);
  const days = daysBetween(from, to) + 1;
  if (days < 1 || days > 1830) throw bad('invalid_range');
  const tz = data.settings.general.timezone;
  const [now, before, series] = await Promise.all([salesBetween(from, to, tz), salesBetween(addDays(from, -days), addDays(from, -1), tz), salesSeries(days <= 31 ? 'day' : days <= 180 ? 'week' : 'month', from, to, tz)]);
  const by = new Map(now.map((r) => [r.item_id, r])), prev = new Map(before.map((r) => [r.item_id, r]));
  // Growth needs the whole earlier period to be inside the synced history.
  const comparable = data.source.history_start != null && data.source.history_start <= addDays(from, -days);
  const items = data.items.map((m) => {
    const s = by.get(m.id), p = prev.get(m.id);
    const units = s?.units ?? 0, revenue = round(s?.revenue ?? 0), profit = s ? round(s.profit) : 0;
    return {
      id: m.id, name: m.name, variant: m.variant, sku: m.sku, image: m.image, category: m.category, cls: m.cls, available: m.available, unlimited: m.unlimited, units, revenue, profit,
      margin: profit != null && revenue ? round((profit / revenue) * 100, 1) : null, ads: round(units / days, 3), growth: comparable && p?.units ? round(((units - p.units) / p.units) * 100, 1) : null,
      turnover: m.available > 0 && !m.unlimited ? round((units * 365) / days / m.available, 2) : null, days_left: m.days_left, last_sale: m.last_sale, trend: m.trend, stock_value: m.stock_value, idle_days: m.idle_days,
    };
  });
  const top = (list, f, dir = 1) => [...list].sort((a, b) => dir * ((f(b) ?? -Infinity) - (f(a) ?? -Infinity))).slice(0, 10).map((m) => m.id);
  const sold = items.filter((m) => m.units > 0), held = items.filter((m) => !m.unlimited && m.available > 0);
  const unlinked = now.filter((r) => !by.has(r.item_id) || !data.byId.has(r.item_id));
  const total = (list, k) => round(list.reduce((n, r) => n + (r[k] ?? 0), 0));
  res.json({
    ...meta(data), from, to, days, comparable, series, items,
    totals: { units: total(now, 'units'), revenue: total(now, 'revenue'), profit: now.some((r) => r.profit == null) ? null : total(now, 'profit'), previous_units: comparable ? total(before, 'units') : null, previous_revenue: comparable ? total(before, 'revenue') : null },
    unlinked: { units: total(unlinked, 'units'), revenue: total(unlinked, 'revenue') },
    rankings: {
      best: top(sold, (m) => m.units), revenue: top(sold, (m) => m.revenue), profitable: top(sold.filter((m) => m.profit != null), (m) => m.profit),
      fastest: data.items.filter((m) => m.ads > 0).sort((a, b) => b.ads - a.ads).slice(0, 10).map((m) => m.id),
      slowest: held.filter((m) => !['new', 'dead'].includes(m.cls)).sort((a, b) => a.units / a.available - b.units / b.available || b.idle_days - a.idle_days).slice(0, 10).map((m) => m.id),
      dead: held.filter((m) => m.cls === 'dead').sort((a, b) => (b.stock_value ?? 0) - (a.stock_value ?? 0) || b.idle_days - a.idle_days).slice(0, 10).map((m) => m.id),
    },
  });
});

router.get('/finance', allow('finance.view'), async (_req, res) => {
  const { data, recovery, plans, summary } = await overview();
  const [history, snapshots] = await Promise.all([
    one(`SELECT COALESCE(sum(oi.revenue), 0)::float8 AS revenue, COALESCE(sum(oi.revenue - oi.quantity * oi.unit_cost) FILTER (WHERE oi.unit_cost IS NOT NULL), 0)::float8 AS profit, count(*) FILTER (WHERE oi.unit_cost IS NULL)::int AS uncosted
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.state = 'sale' AND o.created_at > now() - interval '90 days'`),
    rows('SELECT day, sum(available * cost)::float8 AS cost FROM stock_snapshots WHERE day > $1::date - 90 GROUP BY day ORDER BY day', [data.today]),
  ]);
  const sc = scenarios(recovery, data.settings);
  const advice = [];
  if (summary.missing_cost) advice.push({ k: 'f_missing_cost', p: { items: summary.missing_cost } });
  if (sc.discount.assumed.revenue > 0) advice.push({ k: 'f_discount', p: { money: sc.discount.assumed.revenue, percent: data.settings.recovery.assumed_sell_through_discount } });
  if (sc.bundle.assumed.revenue > 0) advice.push({ k: 'f_bundle', p: { items: sc.bundle.assumed.items } });
  if (sc.keep.cost_90_days > 0) advice.push({ k: 'f_holding', p: { money: sc.keep.cost_90_days, percent: sc.holding_percent } });
  if (plans[30].totals.cost > 0) advice.push({ k: 'f_restock', p: { money: plans[30].totals.cost, items: plans[30].totals.items } });
  if (summary.slow_capital > 0) advice.push({ k: 'f_slow', p: { money: summary.slow_capital, items: summary.classes.slow.items } });
  res.json({
    ...meta(data), summary, scenarios: sc, restock: Object.fromEntries(HORIZONS.map((h) => [h, plans[h].totals])), last_90: { ...history, revenue: round(history.revenue), profit: round(history.profit) }, snapshots, advice,
    trapped: recovery.map((p) => ({ id: p.item.id, name: p.item.name, variant: p.item.variant, sku: p.item.sku, image: p.item.image, units: p.units, invested: p.invested, idle_days: p.item.idle_days, recommended: p.recommended })).sort((a, b) => (b.invested ?? 0) - (a.invested ?? 0)),
  });
});

router.get('/aging', async (_req, res) => {
  const data = await getDataset();
  res.json({ ...meta(data), buckets: aging(data.items, await getReceipts(data), data.today) });
});

// ---- alerts ----
router.get('/alerts', async (_req, res) => {
  const data = await getDataset();
  const list = await rows(`SELECT a.id, a.item_id, a.priority, a.triggers, a.data, a.status, a.created_at, p.name, i.variant_name AS variant, i.sku, p.image_url AS image FROM alerts a JOIN items i ON i.id = a.item_id JOIN products p ON p.id = i.product_id WHERE a.status <> 'resolved'`);
  res.json({ ...meta(data), alerts: list.sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority) || (a.data.days_left ?? 1e9) - (b.data.days_left ?? 1e9)) });
});
router.post('/alerts/refresh', allow('alerts.manage'), async (_req, res) => { invalidate(); res.json(await refreshAlerts()); });
router.post('/alerts/acknowledge', allow('alerts.manage'), async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 2000);
  const { rowCount } = await query("UPDATE alerts SET status = $2, updated_at = now() WHERE id = ANY($1) AND status <> 'resolved'", [ids, req.body.reopen ? 'open' : 'acknowledged']);
  await audit(req, 'alerts.acknowledge', 'alert', null, { count: rowCount });
  res.json({ count: rowCount });
});
