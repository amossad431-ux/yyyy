import { $, $$, actual, api, can, card, cls, connectFirst, currencyLabel, exportMenu, fmt, html, icon, itemCell, kpi, noData, run, searchItem, segments, set, shown, sourceBar, start, t, table } from './app.js';
import { chart } from './charts.js';

let range = 30, from = '', to = '';
const back = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

start(async (view, reload) => {
  let today = new Date().toISOString().slice(0, 10);
  if (range !== 'custom') { today = (await api('/analytics')).to; from = back(today, range - 1); to = today; }
  const d = await api(`/analytics?from=${from}&to=${to}`);
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const f = can('finance.view'), T = d.totals, by = new Map(d.items.map((m) => [m.id, m]));
  const grow = (a, b) => (b ? fmt.signed(((a - b) / b) * 100) : null);
  const vs = (a, b) => (b == null ? t('an.no_compare') : grow(a, b) ? t('an.vs', { change: grow(a, b) }) : '');
  set(view, html`${sourceBar(d)}<div class="toolbar">${segments('range', [...[7, 30, 60, 90].map((n) => [n, t('last_days', { n })]), ['custom', t('custom')]], range)}<form id="range" class="inline" ${range === 'custom' ? '' : 'hidden'}><label>${t('from')} <input type="date" name="from" value="${from}" required></label><label>${t('to')} <input type="date" name="to" value="${to}" required></label><button class="btn">${t('show')}</button></form></div>
    <div class="kpis">${kpi({ label: t('rep.units'), value: fmt.int(T.units), note: vs(T.units, T.previous_units), ic: 'box-open' })}${f ? html`${kpi({ label: t('rep.revenue'), value: fmt.money(T.revenue), note: vs(T.revenue, T.previous_revenue), ic: 'coins' })}${kpi({ label: t('rep.profit'), value: fmt.money(T.profit), note: T.profit == null ? t('an.profit_missing') : t('an.profit_note'), ic: 'sack-dollar' })}` : ''}</div>
    ${d.unlinked.units ? html`<p class="notice warn">${icon('triangle-exclamation')}<span>${t('an.unlinked', { n: d.unlinked.units })}</span></p>` : ''}
    ${card(t('chart.sales'), html`<div id="c"></div>`, { sub: html`${actual()} ${fmt.date(d.from)} – ${fmt.date(d.to)}` })}<div class="grid3">${['best', 'revenue', 'profitable', 'fastest', 'slowest', 'dead'].filter((k) => f || !['revenue', 'profitable'].includes(k)).map((k) => card(t(`rank.${k}`), html`<ol class="rank">${d.rankings[k].map((id) => by.get(id)).filter(Boolean).map((m) => html`<li>${itemCell(m)}<b>${{ best: () => fmt.int(m.units), revenue: () => fmt.money(m.revenue), profitable: () => fmt.money(m.profit), fastest: () => t('days_left_n', { n: fmt.int(m.days_left ?? 0) }), slowest: () => html`<bdi>${m.units} / ${m.available}</bdi>`, dead: () => (f ? fmt.money(m.stock_value) : fmt.int(m.available)) }[k]()}</b></li>`)}</ol>${d.rankings[k].length ? '' : html`<p class="muted">${t('nothing')}</p>`}`, { sub: t(`rank.${k}_sub`) }))}</div>
    ${card(t('an.table'), html`<div id="list"></div>`, { actions: exportMenu('products') })}`);
  chart('#c', { type: d.series.length > 20 ? 'line' : 'bar', labels: d.series.map((r) => fmt.short(r.period)), series: [f ? { label: `${t('col.revenue')} (${currencyLabel()})`, data: d.series.map((r) => shown(r.revenue)) } : { label: t('col.units'), data: d.series.map((r) => r.units) }], format: fmt.int });
  const n = (key, l, cell) => ({ key, label: l, num: true, cell });
  table('#list', { rows: d.items, search: searchItem, sort: 'units', columns: [{ key: 'name', label: t('col.product'), cell: (m) => itemCell(m), wide: true }, { key: 'category', label: t('col.category') }, { key: 'cls', label: t('col.class'), cell: (m) => cls(m.cls) }, n('available', t('col.available'), (m) => (m.unlimited ? '∞' : fmt.int(m.available))), n('units', t('col.units'), (m) => fmt.int(m.units)), f && n('revenue', t('col.revenue'), (m) => fmt.money(m.revenue)), f && n('profit', t('col.profit'), (m) => fmt.money(m.profit)), f && n('margin', t('col.margin'), (m) => fmt.pct(m.margin)), n('ads', t('an.ads'), (m) => fmt.num(m.ads)), n('growth', t('an.growth'), (m) => html`<bdi class="${m.growth > 0 ? 'up' : m.growth < 0 ? 'down' : ''}">${fmt.signed(m.growth)}</bdi>`), n('turnover', t('col.turnover'), (m) => fmt.num(m.turnover, 1)), n('days_left', t('col.days_left'), (m) => fmt.int(m.days_left)), { key: 'last_sale', label: t('col.last_sale'), cell: (m) => fmt.date(m.last_sale) }] });
  $$('[data-range]').forEach((b) => b.addEventListener('click', () => { range = b.dataset.range === 'custom' ? 'custom' : Number(b.dataset.range); run(b, reload); }));
  $('#range').addEventListener('submit', (e) => { e.preventDefault(); from = $('[name=from]').value; to = $('[name=to]').value; run($('button', e.target), reload); });
});
