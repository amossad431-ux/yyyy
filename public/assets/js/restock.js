import { $, $$, api, attr, button, can, card, cls, connectFirst, exportMenu, fmt, forecast, html, itemCell, kpi, noData, query, reason, run, searchItem, segments, session, set, sourceBar, start, t, table, tag } from './app.js';
import { draftOrders } from './po-form.js';

let days = [7, 14, 30].includes(Number(query.get('days'))) ? Number(query.get('days')) : 30, budget = '';
const VERDICT = { strong: ['ok', 'arrow-trend-up'], fair: ['info', 'check'], weak: ['warn', 'arrow-trend-down'], unknown: ['muted', 'question'] };

start(async (view, reload) => {
  const d = await api(`/restock?days=${days}${budget === '' ? '' : `&budget=${budget}`}`);
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const f = can('finance.view'), tot = d.totals, limited = tot.budget > 0;
  set(view, html`${sourceBar(d)}<div class="toolbar">${segments('days', [7, 14, 30].map((n) => [n, t('next_days', { n })]), days)}${f ? html`<form id="budget" class="inline"><label>${t('rs.budget', { currency: session.currency })} <input type="number" name="budget" min="0" step="1" value="${budget === '' ? tot.budget || '' : budget}" placeholder="${t('rs.no_limit')}"></label><button class="btn">${t('rs.calc')}</button></form>` : ''}</div>
    <div class="kpis">${kpi({ label: t('rs.items'), value: fmt.int(tot.items), note: t('units', { n: fmt.int(tot.units) }), ic: 'cart-plus' })}${f ? html`${kpi({ label: t('rs.cost'), value: fmt.money(tot.cost), note: tot.missing_cost ? t('kpi.missing_cost', { n: tot.missing_cost }) : t('rs.full_plan'), ic: 'coins' })}
      ${limited ? kpi({ label: t('rs.funded'), value: fmt.money(tot.funded_cost), note: t('rs.unfunded', { n: tot.unfunded }), ic: 'wallet', tone: tot.unfunded ? 'warn' : '' }) : ''}${kpi({ label: t('rs.at_risk'), value: fmt.money(tot.profit_at_risk), note: t('rs.at_risk_note'), ic: 'triangle-exclamation', tone: tot.profit_at_risk ? 'warn' : '' })}` : ''}</div>
    ${card(t('rs.buy'), html`<div id="buy"></div>`, { sub: html`${forecast()} ${t('rs.formula')}`, actions: html`${can('po.create') ? button(t('rs.create_po'), attr('id', 'po'), { ic: 'file-invoice', kind: 'primary' }) : ''}${exportMenu('restock', `&days=${days}`)}` })}
    ${card(t('rs.skip'), html`<div id="skip"></div>`, { sub: t('rs.skip_sub'), id: 'skipped' })}`);

  const n = (key, l, get, cell) => ({ key, label: l, num: true, get, cell: cell ?? ((r) => fmt.int(get(r))) });
  const buy = table('#buy', {
    rows: d.buy, search: (r) => searchItem(r.item), select: (r) => r.item.id, emptyText: t('rs.none'),
    columns: [{ key: 'name', label: t('col.product'), get: (r) => r.item.name, cell: (r) => html`${itemCell(r.item)}${cls(r.item.cls)}`, wide: true },
      n('quantity', t('rs.qty'), (r) => r.quantity, (r) => html`<b>${fmt.int(r.quantity)}</b>${limited && r.funded_quantity < r.quantity ? html`<small class="block down">${t('rs.funded_n', { n: r.funded_quantity })}</small>` : ''}`),
      { key: 'buy_by', label: t('col.buy_by'), cell: (r) => (r.buy_by <= d.today ? tag('bad', t('rs.now'), 'clock') : fmt.date(r.buy_by)) },
      f && n('cost', t('col.order_cost'), (r) => r.cost, (r) => fmt.money(r.cost)),
      n('available', t('col.available'), (r) => r.item.available, (r) => html`${fmt.int(r.item.available)}<small class="block">${t('rs.incoming', { n: fmt.int(r.item.incoming) })}</small>`), n('ads', t('col.ads'), (r) => r.item.ads, (r) => html`${fmt.num(r.item.ads)}<small class="block" title="7 / 30 / 60 / 90"><bdi>${[7, 30, 60, 90].map((k) => fmt.num(r.item[`ads_${k}`])).join(' / ')}</bdi></small>`),
      n('reorder_point', t('col.reorder_point'), (r) => r.reorder_point, (r) => html`${fmt.int(r.reorder_point)}<small class="block">${t('rs.rop_parts', { lead: r.item.lead_time, safety: r.safety_stock })}</small>`),
      n('loss', t('rs.if_not'), (r) => (f ? r.loss.profit ?? r.loss.revenue : r.expected_demand), (r) => html`${f ? fmt.money(r.loss.profit ?? r.loss.revenue) : t('units', { n: fmt.num(r.expected_demand, 0) })}<small class="block">${r.item.available > 0 && r.item.stockout_date ? t('rs.runs_out', { date: fmt.date(r.item.stockout_date) }) : t('rs.already_out')}</small>`),
      { key: 'verdict', label: t('rs.worth'), get: (r) => ['weak', 'unknown', 'fair', 'strong'].indexOf(r.verdict), cell: (r) => html`${tag(VERDICT[r.verdict][0], t(`verdict.${r.verdict}`), VERDICT[r.verdict][1])}${f && r.margin != null ? html`<small class="block">${t('col.margin')} ${fmt.pct(r.margin)}</small>` : ''}` },
      { key: 'why', label: t('col.why'), sortable: false, wide: true, cell: (r) => html`<small>${r.why.map((w) => reason(w)).join(' ')}</small>` }],
  });
  table('#skip', { rows: d.skip, search: (r) => searchItem(r.item), size: 15, sort: 'value', columns: [{ key: 'name', label: t('col.product'), get: (r) => r.item.name, cell: (r) => itemCell(r.item), wide: true }, { key: 'cls', label: t('col.class'), get: (r) => r.item.cls, cell: (r) => cls(r.item.cls) }, { key: 'decision', label: t('rs.decision'), cell: (r) => t(`dec.${r.decision}`) }, n('available', t('col.available'), (r) => r.item.available), f && n('value', t('col.stock_value'), (r) => r.item.stock_value, (r) => fmt.money(r.item.stock_value)), { key: 'why', label: t('col.why'), sortable: false, wide: true, cell: (r) => html`<small>${r.why.map((w) => reason(w)).join(' ')}</small>` }] });

  $$('[data-days]').forEach((b) => b.addEventListener('click', () => { days = Number(b.dataset.days); run(b, reload); }));
  $('#budget')?.addEventListener('submit', (e) => { e.preventDefault(); budget = $('[name=budget]').value || '0'; run($('button', e.target), reload); });
  $('#po')?.addEventListener('click', (e) => run(e.currentTarget, async () => {
    const picked = buy.picked(), list = d.buy.filter((r) => (picked.size ? picked.has(r.item.id) : true)).map((r) => ({ item_id: r.item.id, name: [r.item.name, r.item.variant].filter(Boolean).join(' - '), sku: r.item.sku, supplier_id: r.item.supplier_id, quantity: limited ? r.funded_quantity : r.quantity, unit_cost: r.item.purchase_price })).filter((l) => l.quantity > 0);
    if (await draftOrders(list)) location.href = '/purchase-orders.html?status=draft';
  }));
  if (query.get('tab') === 'skip') { $('#skipped').scrollIntoView(); query.delete('tab'); }
});
