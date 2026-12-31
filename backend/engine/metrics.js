import { addDays, daysBetween } from '../lib/time.js';

const round = (n, d = 2) => (n == null ? null : Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d);
export { round };

/** Weights of the 7, 30 and 90 day averages in the demand forecast. */
const WEIGHTS = [[7, 0.2], [30, 0.5], [90, 0.3]];

/**
 * All per-item numbers, from recorded sales and stock only.
 * raw.sales: [{ day, units, revenue, cost, uncosted }] for the last 180 days, days in store time.
 */
export function computeMetrics(raw, ctx) {
  const { today, historyStart, settings } = ctx;
  const { sales, outDays = [] } = raw;
  const soldOn = new Map(sales.map((s) => [s.day, s]));
  const out = new Set(outDays.filter((d) => !soldOn.has(d)));

  const listedDay = raw.listed_day ?? null;
  // An item can only have sold since it was listed, and we only see sales since the synced history starts.
  const since = [listedDay ?? raw.first_seen_day, historyStart].filter(Boolean).reduce((a, b) => (a > b ? a : b), '0000-01-01');
  const firstSale = raw.first_sale ?? null;
  const visibleSince = firstSale && firstSale < since ? (firstSale > (historyStart ?? '') ? firstSale : historyStart ?? firstSale) : since;

  const sum = (from, to) => {
    const t = { units: 0, revenue: 0, cost: 0, uncosted: 0, weeks: new Set() };
    for (const s of sales) {
      if (s.day < from || s.day > to) continue;
      t.units += s.units; t.revenue += s.revenue; t.cost += s.cost; t.uncosted += s.uncosted;
      t.weeks.add(Math.floor(daysBetween(s.day, to) / 7));
    }
    return t;
  };
  /** Days in the window on which the item could have sold. Never under 7, so one early sale does not look like a trend. */
  const sellableDays = (w, end) => {
    const from = [addDays(end, 1 - w), visibleSince].reduce((a, b) => (a > b ? a : b));
    if (from > end) return Math.min(7, w);
    let days = daysBetween(from, end) + 1;
    for (const d of out) if (d >= from && d <= end) days--;
    return Math.max(days, Math.min(7, w));
  };
  const windowAt = (w, end) => sum(addDays(end, 1 - w), end);

  const w = {};
  for (const n of [7, 30, 60, 90]) {
    const t = windowAt(n, today);
    w[`units_${n}`] = t.units;
    w[`revenue_${n}`] = round(t.revenue);
    w[`profit_${n}`] = t.uncosted ? null : round(t.revenue - t.cost);
    w[`ads_${n}`] = round(t.units / sellableDays(n, today), 3);
  }
  const activeWeeks = windowAt(90, today).weeks.size;
  const lastSale = raw.last_sale ?? null;
  const daysSinceSale = lastSale ? daysBetween(lastSale, today) : null;

  // A sold-out item has no recent sales because there is nothing to sell. Measure its demand up to its last sale.
  const soldOut = !raw.unlimited && raw.available <= 0;
  const preStockout = soldOut && lastSale && daysSinceSale > 0 && daysSinceSale <= 90;
  const end = preStockout ? lastSale : today;
  let ads = 0;
  for (const [n, weight] of WEIGHTS) ads += weight * (windowAt(n, end).units / sellableDays(n, end));
  if (soldOut && !preStockout && daysSinceSale !== 0) ads = 0;
  const basisUnits90 = windowAt(90, end).units;
  const basisUnits30 = windowAt(30, end).units;
  const basisWeeks = windowAt(90, end).weeks.size;

  const prev30 = sum(addDays(today, -59), addDays(today, -30)).units;
  const visibleDays = daysBetween(visibleSince, today) + 1;
  const trend = visibleDays >= 60 && prev30 > 0 ? round(((w.units_30 - prev30) / prev30) * 100, 1) : null;

  // Idle time counts from the last sale, or from when stock came back if that is later.
  const idleFrom = [lastSale ?? (visibleSince === '0000-01-01' ? raw.first_seen_day : visibleSince), raw.restocked_day, raw.last_received_day]
    .filter(Boolean).reduce((a, b) => (a > b ? a : b));
  const idleDays = daysBetween(idleFrom, today);

  const available = raw.available;
  const units = Math.max(available, 0);
  const daysLeft = raw.unlimited || ads <= 0 ? null : round(units / ads, 1);
  const cost = raw.cost, price = raw.price;
  const avgStock = raw.avg_stock ?? units;
  const leadTime = raw.lead_time_days ?? raw.supplier_lead_time ?? settings.restock.default_lead_time_days;
  const purchasePrice = raw.purchase_price ?? cost;

  return {
    id: raw.id, product_id: raw.product_id, salla_id: raw.salla_id, name: raw.name, variant: raw.variant_name, sku: raw.sku, image: raw.image_url,
    url: raw.url, category: raw.category, status: raw.status, unlimited: raw.unlimited,
    price, regular_price: raw.regular_price, cost, cost_source: raw.cost_source,
    margin: cost != null && price > 0 ? round(((price - cost) / price) * 100, 1) : null,
    available, reserved: raw.reserved, on_hand: available + raw.reserved, incoming: raw.incoming,
    stock_value: raw.unlimited ? 0 : cost == null ? null : round(units * cost),
    sales_value: raw.unlimited ? 0 : round(units * (price ?? 0)),
    ...w,
    units_prev_30: prev30, active_weeks: activeWeeks, units_total: raw.units_total, revenue_total: raw.revenue_total,
    profit_total: raw.uncosted_total ? null : round(raw.revenue_total - raw.cost_total),
    salla_sold: raw.salla_sold,
    ads: round(ads, 3), demand_basis: preStockout ? 'pre_stockout' : 'recent',
    basis_units_30: basisUnits30, basis_units_90: basisUnits90, basis_weeks: basisWeeks,
    confidence: basisUnits90 >= 20 ? 'high' : basisUnits90 >= 6 ? 'medium' : 'low',
    trend, last_sale: lastSale, days_since_sale: daysSinceSale, idle_days: idleDays,
    listed_day: listedDay, age_days: daysBetween(listedDay ?? raw.first_seen_day, today), age_known: Boolean(listedDay), visible_days: visibleDays,
    turnover: avgStock > 0 ? round((w.units_90 * 365) / Math.min(90, Math.max(visibleDays, 7)) / avgStock, 2) : null,
    turnover_basis: raw.avg_stock == null ? 'current_stock' : 'average_stock',
    days_left: daysLeft, stockout_date: daysLeft == null ? null : addDays(today, Math.min(Math.floor(daysLeft), 36500)),
    lead_time: leadTime, lead_time_assumed: raw.lead_time_days == null && raw.supplier_lead_time == null,
    min_stock: raw.min_stock, safety_stock_override: raw.safety_stock, item_moq: raw.moq,
    moq: Math.max(raw.supplier_item_moq ?? 0, raw.moq ?? 0) || null, supplier_moq: raw.supplier_moq,
    supplier_id: raw.supplier_id, supplier_name: raw.supplier_name, purchase_price: purchasePrice,
    do_not_restock: raw.do_not_restock,
  };
}
