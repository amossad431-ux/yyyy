import { one, rows } from '../db.js';
import { actionCenter } from '../engine/actions.js';
import { getDataset, getRecovery, salesBetween } from '../engine/dataset.js';
import { summary } from '../engine/finance.js';
import { round } from '../engine/metrics.js';
import { planRestock } from '../engine/restock.js';
import { addDays, daysBetween } from '../lib/time.js';

/** The last finished day, week (Sunday to Saturday) or month before `today`. */
export function period(type, today) {
  if (type === 'daily') return [addDays(today, -1), addDays(today, -1)];
  if (type === 'weekly') {
    const end = addDays(today, -1 - new Date(`${today}T00:00:00Z`).getUTCDay());
    return [addDays(end, -6), end];
  }
  const end = addDays(`${today.slice(0, 7)}-01`, -1);
  return [`${end.slice(0, 7)}-01`, end];
}

const totals = (list) => ({
  units: list.reduce((n, r) => n + r.units, 0), revenue: round(list.reduce((n, r) => n + r.revenue, 0)),
  profit: list.some((r) => r.profit == null) ? null : round(list.reduce((n, r) => n + r.profit, 0)),
  uncosted_items: list.filter((r) => r.profit == null).length,
});

export async function overview() {
  const data = await getDataset();
  const recovery = await getRecovery(data);
  const plans = Object.fromEntries([7, 14, 30].map((h) => [h, planRestock(data.items, h, data.settings, data.today, data.settings.restock.monthly_budget)]));
  return { data, recovery, plans, summary: summary(data.items, recovery, data.settings), actions: actionCenter({ items: data.items, plan7: plans[7], plan30: plans[30], recovery, settings: data.settings, today: data.today }) };
}

export async function buildReport(type) {
  const { data, plans, summary: sum, actions } = await overview();
  const [start, end] = period(type, data.today);
  const days = daysBetween(start, end) + 1;
  const tz = data.settings.general.timezone;
  const [sales, before, orders, previous] = await Promise.all([
    salesBetween(start, end, tz), salesBetween(addDays(start, -days), addDays(start, -1), tz),
    one(`SELECT count(*) FILTER (WHERE state = 'sale')::int AS sale, count(*) FILTER (WHERE state = 'returned')::int AS returned, count(*) FILTER (WHERE state = 'void')::int AS void
      FROM orders WHERE created_at >= $1::date::timestamp AT TIME ZONE $3 AND created_at < ($2::date + 1)::timestamp AT TIME ZONE $3`, [start, end, tz]),
    one('SELECT data FROM reports WHERE type = $1 AND period_start < $2 ORDER BY period_start DESC LIMIT 1', [type, start]),
  ]);
  const brief = (m) => ({ id: m.id, name: m.name, variant: m.variant, sku: m.sku, image: m.image, available: m.available, days_left: m.days_left, stockout_date: m.stockout_date, stock_value: m.stock_value, idle_days: m.idle_days, cls: m.cls });
  const changed = (cls) => previous ? data.items.filter((m) => m.cls === cls && previous.data.classes[m.id] && previous.data.classes[m.id] !== cls).map(brief) : null;
  const report = {
    type, start, end, store: data.source.store, currency: data.currency, source: data.source, as_of: data.as_of,
    sales: { ...totals(sales), orders: orders.sale, returned: orders.returned, cancelled: orders.void }, previous: totals(before),
    sold: sales.sort((a, b) => b.units - a.units || b.revenue - a.revenue).slice(0, 50).map((r) => {
      const m = data.byId.get(r.item_id);
      return { id: r.item_id, name: m?.name ?? r.name, variant: m?.variant ?? null, sku: m?.sku ?? null, image: m?.image ?? null, units: r.units, revenue: round(r.revenue), profit: round(r.profit), available: m?.available ?? null };
    }),
    stockout: data.items.filter((m) => m.available > 0 && m.days_left != null && m.days_left <= 14 && ['fast', 'normal'].includes(m.cls)).sort((a, b) => a.days_left - b.days_left).map(brief),
    restock: plans[7].buy.slice(0, 50).map((r) => ({ ...brief(r.item), quantity: r.quantity, cost: r.cost, buy_by: r.buy_by })),
    restock_total: plans[7].totals,
    new_slow: changed('slow'), new_dead: changed('dead'),
    capital: { trapped: sum.trapped, slow_capital: sum.slow_capital, cost_value: sum.cost_value, dead_items: sum.classes.dead.items, missing_cost: sum.missing_cost },
    actions: { today: actions.today.slice(0, 15), week: actions.week.slice(0, 15), clearance: actions.clearance.slice(0, 15), stop: actions.stop.slice(0, 15) },
    classes: Object.fromEntries(data.items.map((m) => [m.id, m.cls])),
  };
  const saved = await one(`INSERT INTO reports (type, period_start, period_end, data) VALUES ($1,$2,$3,$4)
    ON CONFLICT (type, period_start) DO UPDATE SET data = $4, created_at = now() RETURNING id`, [type, start, end, JSON.stringify(report)]);
  return { id: saved.id, ...report };
}

export const listReports = () => rows("SELECT id, type, period_start, period_end, created_at, data->'sales' AS sales FROM reports ORDER BY period_end DESC, id DESC LIMIT 200");
