import { round } from './metrics.js';

const pct = (n) => n / 100;
/** Money result of selling `units` at `price`. All of it is a forecast. */
const outcome = (price, cost, units) => ({
  price: round(price), units, revenue: round(price * units),
  profit: cost == null ? null : round((price - cost) * units),
  below_cost: cost != null && price < cost,
});

export function discountPercent(m, r, c) {
  return m.idle_days >= c.dead_days_3 ? r.discount_3 : m.idle_days >= c.dead_days_2 ? r.discount_2 : r.discount_1;
}

/** Best sellers to pair with `m`: bought together in real orders first, then same category, then speed. */
export function partners(m, sellers, pairs) {
  return sellers.filter((x) => x.product_id !== m.product_id).map((x) => ({ x, together: pairs.get(pairKey(m.id, x.id)) ?? 0 }))
    .sort((a, b) => b.together - a.together || (b.x.category === m.category) - (a.x.category === m.category) || b.x.ads - a.x.ads)
    .slice(0, 3)
    .map(({ x, together }) => ({ id: x.id, name: x.name, variant: x.variant, sku: x.sku, image: x.image, price: x.price, cost: x.cost, available: x.available, ads: x.ads, together, same_category: x.category === m.category }));
}
export const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export function recoveryPlan(m, { sellers, pairs, settings }) {
  const r = settings.recovery, c = settings.classification;
  const units = Math.max(m.available, 0);
  const invested = m.cost == null ? null : round(units * m.cost);
  const base = { item: m, units, invested, original_price: m.price, partners: partners(m, sellers, pairs) };
  if (!m.price) return { ...base, strategies: [], recommended: null, missing: ['price'] };

  // Strategy 1: never suggest a price under cost here. That is what liquidation is for.
  const wanted = discountPercent(m, r, c);
  const wantedPrice = m.price * (1 - pct(wanted));
  const price = m.cost != null && wantedPrice < m.cost ? Math.min(m.price, m.cost) : wantedPrice;
  const discount = {
    key: 'discount', percent: round((1 - price / m.price) * 100, 0), limited_by_cost: price > wantedPrice,
    all: outcome(price, m.cost, units),
    assumed: outcome(price, m.cost, Math.round(units * pct(r.assumed_sell_through_discount))), assumption: r.assumed_sell_through_discount,
  };

  const strategies = [discount];
  const mate = base.partners[0];
  if (mate?.price) {
    const together = m.price + mate.price;
    const cost = m.cost == null || mate.cost == null ? null : m.cost + mate.cost;
    let bundle = together * (1 - pct(r.bundle_discount));
    if (cost != null && bundle < cost) bundle = Math.min(together, cost);
    const max = Math.min(units, Math.max(mate.available, 0));
    const reach = Math.min(max, Math.round(mate.ads * 30 * pct(r.assumed_bundle_attach)));
    strategies.push({
      key: 'bundle', with: mate, percent: round((1 - bundle / together) * 100, 0), separate_price: round(together), total_cost: cost == null ? null : round(cost),
      all: outcome(bundle, cost, max), assumed: outcome(bundle, cost, reach), assumption: r.assumed_bundle_attach, reduction: units ? round((max / units) * 100, 0) : 0,
    });
    strategies.push({ key: 'cross_sell', with: base.partners });
  }

  const bogoPrice = m.price / 2;
  const type = units >= 2 && m.cost != null && bogoPrice >= m.cost ? 'bogo'
    : m.idle_days >= c.dead_days_3 ? 'clearance' : m.last_sale ? 'retargeting' : 'limited_offer';
  strategies.push({ key: 'campaign', type, price: round(type === 'bogo' ? m.price : price), percent: discount.percent });

  if (m.cost != null) {
    const floor = Math.min(m.price, m.cost * pct(r.liquidation_percent_of_cost));
    const sold = Math.round(units * pct(r.assumed_sell_through_liquidation));
    strategies.push({
      key: 'liquidation', floor: round(floor), all: outcome(floor, m.cost, units), assumed: outcome(floor, m.cost, sold),
      assumption: r.assumed_sell_through_liquidation, remaining: units - sold, loss: round(Math.max(0, (m.cost - floor) * units)),
    });
  }

  const margin = m.margin ?? 0;
  const recommended = m.idle_days >= c.dead_days_3 && margin < 15 && m.cost != null ? 'liquidation'
    : mate?.together > 0 || (discount.limited_by_cost && mate) ? 'bundle' : 'discount';
  return { ...base, strategies, recommended, missing: m.cost == null ? ['cost'] : [] };
}
