export const CLASSES = ['fast', 'normal', 'slow', 'dead', 'new', 'inactive'];

/**
 * Returns { cls, dead_level, why }. `why` is a list of { k, p } that i18n.js turns into sentences,
 * so every class comes with the numbers behind it.
 *
 * Two classes go beyond fast/normal/slow/dead, because putting these items there would be a guess:
 *   new      - too little time on sale to judge
 *   inactive - no stock and no recent demand, so there is nothing to clear
 */
export function classify(m, t) {
  const why = [];
  const add = (k, p = {}) => why.push({ k, p });
  const basis = () => m.demand_basis === 'pre_stockout' && add('basis_pre_stockout', { date: m.last_sale });

  const fast = m.basis_units_30 >= t.fast_min_units_30d && m.basis_weeks >= t.fast_min_active_weeks;
  const soldOut = !m.unlimited && m.available <= 0;

  if (soldOut && (m.days_since_sale == null || m.days_since_sale >= t.dead_days_1)) {
    if (m.days_since_sale == null) add('no_stock_never_sold', { days: m.visible_days });
    else add('no_stock_no_sales', { days: m.days_since_sale });
    return { cls: 'inactive', dead_level: null, why };
  }

  if (!fast && !m.unlimited && m.available > 0 && m.idle_days >= t.dead_days_1) {
    const level = m.idle_days >= t.dead_days_3 ? t.dead_days_3 : m.idle_days >= t.dead_days_2 ? t.dead_days_2 : t.dead_days_1;
    if (m.last_sale) add('no_sale_since', { date: m.last_sale, days: m.days_since_sale, limit: level });
    else add('never_sold', { days: m.idle_days, limit: level });
    if (m.stock_value) add('capital_held', { units: m.available, money: m.stock_value });
    return { cls: 'dead', dead_level: level, why };
  }

  if (fast) {
    add('strong_velocity', { units: m.basis_units_30, limit: t.fast_min_units_30d, weeks: m.basis_weeks });
    basis();
    if (m.days_left != null && m.days_left > t.slow_coverage_days) add('excess_cover', { days: Math.round(m.days_left), limit: t.slow_coverage_days });
    return { cls: 'fast', dead_level: null, why };
  }

  if (m.age_days < t.new_days) {
    add(m.age_known ? 'listed_recently' : 'age_unknown', { days: m.age_days, limit: t.new_days, units: m.units_30 });
    return { cls: 'new', dead_level: null, why };
  }

  const decline = m.trend != null && m.units_prev_30 >= 4 && m.trend <= -t.decline_percent && m.demand_basis === 'recent';
  if (m.basis_units_90 < t.normal_min_units_90d) add('few_sales', { units: m.basis_units_90, limit: t.normal_min_units_90d });
  if (!soldOut && !m.unlimited && m.idle_days >= t.slow_idle_days) add('idle', { days: m.idle_days, limit: t.slow_idle_days });
  if (!soldOut && m.days_left != null && m.days_left > t.slow_coverage_days) add('excess_cover', { days: Math.round(m.days_left), limit: t.slow_coverage_days });
  if (decline) add('declining', { percent: Math.abs(m.trend), before: m.units_prev_30, now: m.units_30 });
  if (why.length) {
    basis();
    return { cls: 'slow', dead_level: null, why };
  }
  add('steady', { units: m.basis_units_90, limit: t.normal_min_units_90d });
  basis();
  return { cls: 'normal', dead_level: null, why };
}
