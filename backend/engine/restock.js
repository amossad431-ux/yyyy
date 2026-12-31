import { addDays } from '../lib/time.js';
import { round } from './metrics.js';

export const HORIZONS = [7, 14, 30];

export function stockTargets(m, s) {
  const leadDemand = m.ads * m.lead_time;
  // Day-to-day demand is treated as Poisson, so its spread over the lead time is the square root of the demand.
  const safety = m.safety_stock_override ?? Math.ceil(s.service_level_z * Math.sqrt(leadDemand));
  return { safety_stock: safety, reorder_point: Math.ceil(leadDemand + safety) };
}

/**
 * Restock decision for one item and one planning period.
 * Reorder Point = Average Daily Sales x Lead Time + Safety Stock.
 * Quantity = demand over (lead time + period) + safety stock - available - incoming, raised to the MOQ.
 */
export function restockItem(m, horizon, s, today) {
  const { safety_stock, reorder_point } = stockTargets(m, s);
  const position = m.available + m.incoming;
  const why = [];
  const result = {
    item: m, horizon, safety_stock, reorder_point, position,
    expected_demand: round(m.ads * horizon, 1), restock: false, quantity: 0, buy_by: null, cost: null, loss: null, verdict: null, why, decision: 'enough',
  };
  const no = (decision, k, p = {}) => { result.decision = decision; why.push({ k, p }); return result; };

  if (m.unlimited) return no('not_tracked', 'r_unlimited');
  if (m.do_not_restock) return no('blocked', 'r_blocked');
  if (m.cls === 'dead') return no('do_not_restock', 'r_dead', { days: m.idle_days });
  if (m.cls === 'inactive') return no('do_not_restock', 'r_inactive');
  if (m.ads <= 0) return no('no_demand', 'r_no_demand');
  if (m.cls === 'slow') return no('do_not_restock', 'r_slow', { units: m.basis_units_90 });
  if (m.cls === 'new' && m.basis_units_90 < 2) return no('wait', 'r_new', { units: m.basis_units_90 });

  const unitProfit = m.purchase_price != null && m.price ? m.price - m.purchase_price : null;
  const margin = unitProfit == null ? null : round((unitProfit / m.price) * 100, 1);
  if (margin != null && margin <= 0) return no('do_not_restock', 'r_loss_making', { margin });

  if (position - m.ads * horizon > reorder_point) return no('enough', 'r_enough', { units: position, rop: reorder_point });

  const need = Math.max(1, Math.ceil(m.ads * (m.lead_time + horizon) + safety_stock - Math.max(position, 0)));
  let quantity = need;
  if (m.moq && quantity < m.moq) {
    quantity = m.moq;
    why.push({ k: 'r_moq', p: { moq: m.moq, need } });
    const cover = (Math.max(position, 0) + quantity) / m.ads;
    if (cover > s.max_coverage_days) {
      result.need = need;
      return no('moq_too_large', 'r_moq_too_large', { days: Math.round(cover), limit: s.max_coverage_days });
    }
  }
  const daysToReorder = Math.max(0, Math.floor((position - reorder_point) / m.ads));

  // Units missed if nothing is ordered before the end of the period: goods would arrive a lead time after that.
  const lost = Math.max(0, m.ads * (horizon + m.lead_time) - Math.max(position, 0));
  result.restock = true;
  result.decision = 'restock';
  result.quantity = quantity;
  result.need = need;
  result.buy_by = addDays(today, daysToReorder);
  result.cost = m.purchase_price == null ? null : round(quantity * m.purchase_price);
  result.margin = margin;
  result.unit_profit = unitProfit == null ? null : round(unitProfit);
  result.loss = {
    stockout_date: m.stockout_date,
    units: round(lost, 1),
    revenue: m.price ? round(lost * m.price) : null,
    profit: unitProfit == null ? null : round(lost * unitProfit),
  };
  result.verdict = margin == null ? 'unknown' : margin < s.min_margin_percent ? 'weak' : m.cls === 'fast' ? 'strong' : 'fair';
  why.unshift({ k: 'r_below_rop', p: { units: position, rop: reorder_point, days: horizon } });
  if (m.demand_basis === 'pre_stockout') why.push({ k: 'basis_pre_stockout', p: { date: m.last_sale } });
  if (m.confidence === 'low') why.push({ k: 'low_confidence', p: { units: m.basis_units_90 } });
  if (m.lead_time_assumed) why.push({ k: 'lead_assumed', p: { days: m.lead_time } });
  if (m.purchase_price == null) why.push({ k: 'cost_missing', p: {} });
  return result;
}

const RANK = { strong: 3, fair: 2, unknown: 1, weak: 0 };

/** Fast profitable items first, then by profit protected per unit of money spent. */
export function planRestock(items, horizon, settings, today, budget = 0) {
  const all = items.map((m) => restockItem(m, horizon, settings.restock, today));
  const buy = all.filter((r) => r.restock).sort((a, b) =>
    RANK[b.verdict] - RANK[a.verdict] || (b.loss.profit ?? 0) / (b.cost || 1) - (a.loss.profit ?? 0) / (a.cost || 1) || b.item.ads - a.item.ads);
  let left = budget;
  for (const r of buy) {
    r.funded_quantity = r.quantity;
    if (budget > 0) {
      if (r.cost == null) r.funded_quantity = 0;
      else {
        const price = r.item.purchase_price;
        const can = price > 0 ? Math.min(r.quantity, Math.floor((left + 1e-9) / price)) : r.quantity;
        r.funded_quantity = can >= (r.item.moq ?? 1) ? can : 0;
        left -= r.funded_quantity * price;
      }
    }
    r.funded_cost = r.cost == null ? null : round(r.funded_quantity * r.item.purchase_price);
  }
  const total = (k) => round(buy.reduce((n, r) => n + (r[k] ?? 0), 0));
  return {
    horizon, buy, skip: all.filter((r) => !r.restock),
    totals: {
      items: buy.length, units: buy.reduce((n, r) => n + r.quantity, 0), cost: total('cost'), missing_cost: buy.filter((r) => r.cost == null).length,
      budget, funded_cost: total('funded_cost'), unfunded: buy.filter((r) => r.funded_quantity < r.quantity).length,
      profit_at_risk: round(buy.reduce((n, r) => n + (r.loss.profit ?? 0), 0)), revenue_at_risk: round(buy.reduce((n, r) => n + (r.loss.revenue ?? 0), 0)),
    },
  };
}
