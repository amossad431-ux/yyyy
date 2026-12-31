import { round } from './metrics.js';
import { daysBetween } from '../lib/time.js';

const sum = (list, f) => round(list.reduce((n, x) => n + (f(x) ?? 0), 0));

export function summary(items, plans, settings) {
  const stocked = items.filter((m) => !m.unlimited && m.available > 0);
  const by = (cls) => stocked.filter((m) => m.cls === cls);
  const products = new Set(items.map((m) => m.product_id)).size;
  const count = (f) => items.filter(f).length;
  const cost = sum(stocked, (m) => m.stock_value), sales = sum(stocked.filter((m) => m.cost != null), (m) => m.sales_value);
  const dead = by('dead'), slow = by('slow');
  return {
    products, items: items.length, units: stocked.reduce((n, m) => n + m.available, 0), reserved_units: items.reduce((n, m) => n + m.reserved, 0),
    cost_value: cost, sales_value: sum(stocked, (m) => m.sales_value), potential_profit: round(sales - cost),
    missing_cost: stocked.filter((m) => m.cost == null).length, missing_cost_units: stocked.filter((m) => m.cost == null).reduce((n, m) => n + m.available, 0),
    incoming_value: sum(items, (m) => m.incoming * (m.purchase_price ?? 0)),
    low_stock: count((m) => isLow(m, settings)), out_of_stock: count((m) => !m.unlimited && m.available <= 0),
    classes: Object.fromEntries(['fast', 'normal', 'slow', 'dead', 'new', 'inactive'].map((c) => [c, {
      items: count((m) => m.cls === c), units: by(c).reduce((n, m) => n + m.available, 0), capital: sum(by(c), (m) => m.stock_value), sales_value: sum(by(c), (m) => m.sales_value),
    }])),
    trapped: sum(dead, (m) => m.stock_value), slow_capital: sum(slow, (m) => m.stock_value),
    trapped_missing_cost: dead.filter((m) => m.cost == null).length,
    recoverable: sum(plans.filter((p) => p.invested != null), (p) => p.strategies.find((s) => s.key === 'discount')?.assumed.revenue),
  };
}

export const isLow = (m, settings) => !m.unlimited && m.available > 0
  && m.available <= Math.max(m.min_stock ?? settings.restock.default_low_stock, ['fast', 'normal'].includes(m.cls) ? m.reorder_point : 0);

/** What happens over the next 90 days to the money in dead stock, under each choice. */
export function scenarios(plans, settings) {
  const known = plans.filter((p) => p.invested != null && p.strategies.length);
  const invested = sum(known, (p) => p.invested);
  const pick = (p, key) => p.strategies.find((s) => s.key === key);
  const total = (key, scope) => {
    const list = known.map((p) => pick(p, key)?.[scope]).filter(Boolean);
    return { items: list.length, revenue: sum(list, (o) => o.revenue), profit: sum(list, (o) => o.profit) };
  };
  return {
    items: known.length, missing_cost: plans.length - known.length, invested,
    holding_percent: settings.recovery.holding_cost_percent_year,
    keep: { cost_90_days: round((invested * settings.recovery.holding_cost_percent_year) / 100 / 365 * 90), recovered: 0 },
    discount: { assumed: total('discount', 'assumed'), all: total('discount', 'all') },
    bundle: { assumed: total('bundle', 'assumed'), all: total('bundle', 'all') },
    liquidation: { assumed: total('liquidation', 'assumed'), all: total('liquidation', 'all'), loss: sum(known, (p) => pick(p, 'liquidation')?.loss) },
  };
}

export const BUCKETS = [[0, 30], [31, 60], [61, 90], [91, 120], [121, null]];

/**
 * Ages the current stock first in, first out: recorded receipts cover the newest units,
 * whatever is left dates from when the store listed the item (or from when this app first saw it).
 */
export function aging(items, receipts, today) {
  const buckets = BUCKETS.map(([from, to]) => ({ from, to, products: new Set(), units: 0, cost: 0, items: [], estimated_units: 0 }));
  for (const m of items) {
    if (m.unlimited || m.available <= 0) continue;
    let left = m.available;
    const put = (units, age, estimated) => {
      const b = buckets.find((x) => age >= x.from && (x.to == null || age <= x.to)) ?? buckets[0];
      b.products.add(m.product_id); b.units += units; b.cost += units * (m.cost ?? 0);
      if (estimated) b.estimated_units += units;
      b.items.push({ id: m.id, name: m.name, variant: m.variant, sku: m.sku, image: m.image, units, age, cost: m.cost == null ? null : round(units * m.cost), cls: m.cls, estimated });
    };
    for (const r of receipts.get(m.id) ?? []) {
      if (left <= 0) break;
      const units = Math.min(left, r.units);
      put(units, daysBetween(r.day, today), false);
      left -= units;
    }
    if (left > 0) put(left, m.age_days, !m.age_known);
  }
  const total = buckets.reduce((n, b) => n + b.cost, 0);
  return buckets.map((b) => ({ ...b, products: b.products.size, cost: round(b.cost), share: total ? round((b.cost / total) * 100, 1) : 0, items: b.items.sort((x, y) => (y.cost ?? 0) - (x.cost ?? 0)) }));
}
