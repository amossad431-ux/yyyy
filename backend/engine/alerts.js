const ORDER = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
export const priorityRank = (p) => ORDER.indexOf(p);

/** One alert per item: the highest priority of everything that applies, with the list of triggers. */
export function evaluateAlert(m) {
  if (m.unlimited || m.do_not_restock) return null;
  const triggers = [];
  const add = (k, priority, p = {}) => triggers.push({ k, priority, p });
  const selling = ['fast', 'normal'].includes(m.cls);
  const demand = m.ads > 0 && m.cls !== 'dead' && m.cls !== 'inactive';

  if (m.available < 0) add('a_oversold', 'CRITICAL', { units: -m.available });
  else if (m.available === 0 && demand) add('a_out', selling ? 'CRITICAL' : 'MEDIUM', { ads: m.ads });
  else if (demand && m.days_left != null) {
    const d = Math.floor(m.days_left);
    if (m.days_left <= 7) add('a_out_7', m.cls === 'fast' ? 'CRITICAL' : selling ? 'HIGH' : 'LOW', { days: d });
    else if (m.days_left <= 14) add('a_out_14', selling ? (m.cls === 'fast' ? 'HIGH' : 'MEDIUM') : 'LOW', { days: d });
    else if (m.days_left <= 30 && selling) add('a_out_30', 'LOW', { days: d });
    if (selling && m.days_left <= m.lead_time && !m.incoming) add('a_cover', 'HIGH', { days: d, lead: m.lead_time });
  }
  if (m.min_stock != null && m.available >= 0 && m.available <= m.min_stock) add('a_min', m.available <= m.min_stock / 2 ? 'HIGH' : 'MEDIUM', { units: m.available, limit: m.min_stock });
  if (!triggers.length) return null;
  triggers.sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority));
  return { item_id: m.id, priority: triggers[0].priority, triggers };
}
