import { isLow } from './finance.js';

/** The daily action centre. Each row has a reason and the money it is about. */
export function actionCenter({ items, plan7, plan30, recovery, settings, today }) {
  const row = (m, why, impact, extra = {}) => ({ id: m.id, name: m.name, variant: m.variant, sku: m.sku, image: m.image, available: m.available, cls: m.cls, why, impact, ...extra });
  const today_ = [], week = [];
  const urgent = new Set();
  for (const r of plan7.buy) {
    const m = r.item;
    const impact = { k: 'i_at_risk', money: r.loss.profit ?? r.loss.revenue, kind: r.loss.profit == null ? 'revenue' : 'profit' };
    const extra = { quantity: r.quantity, cost: r.cost, buy_by: r.buy_by };
    if (r.buy_by <= today && (m.available <= 0 || m.days_left <= Math.max(7, m.lead_time))) { today_.push(row(m, r.why, impact, extra)); urgent.add(m.id); } else week.push(row(m, r.why, impact, extra));
  }
  for (const m of items) if (m.available < 0 && !urgent.has(m.id)) today_.unshift(row(m, [{ k: 'a_oversold', p: { units: -m.available } }], { k: 'i_orders', money: m.price == null ? null : -m.available * m.price, kind: 'revenue' }));

  const monitor = items.filter((m) => m.available > 0 && (m.cls === 'slow' || (m.trend != null && m.trend <= -settings.classification.decline_percent && m.units_prev_30 >= 2)))
    .map((m) => row(m, m.trend != null && m.trend < 0 && m.cls !== 'slow' ? [{ k: 'declining', p: { percent: Math.abs(m.trend), before: m.units_prev_30, now: m.units_30 } }] : m.why, { k: 'i_capital', money: m.stock_value, kind: 'capital' }));

  const clearance = recovery.filter((p) => p.recommended).map((p) => {
    const s = p.strategies.find((x) => x.key === p.recommended);
    return row(p.item, p.item.why, { k: 'i_recover', money: s.assumed?.revenue ?? null, kind: 'revenue' }, { strategy: p.recommended, price: s.all?.price, percent: s.percent, below_cost: s.all?.below_cost ?? false });
  });

  const stop = plan30.skip.filter((r) => ['do_not_restock', 'moq_too_large'].includes(r.decision) && (r.item.available > 0 || r.item.units_90 > 0))
    .map((r) => row(r.item, r.why, { k: 'i_capital', money: r.item.stock_value, kind: 'capital' }));

  const byMoney = (a, b) => (b.impact.money ?? 0) - (a.impact.money ?? 0);
  return {
    today: today_.sort(byMoney), week: week.sort(byMoney), monitor: monitor.sort(byMoney), clearance: clearance.sort(byMoney), stop: stop.sort(byMoney),
    low_stock: items.filter((m) => isLow(m, settings)).length,
  };
}
