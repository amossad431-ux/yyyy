import { $$, api, attr, button, can, card, cls, connectFirst, currencyLabel, exportMenu, fmt, html, itemCell, noData, searchItem, set, shown, sourceBar, start, t, table } from './app.js';
import { chart } from './charts.js';

start(async (view) => {
  const d = await api('/aging');
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const f = can('finance.view'), b = d.buckets, name = (x) => t('bucket', { from: x.from, to: x.to ?? '' });
  let open = b.findLastIndex((x) => x.items.length);
  if (open < 0) open = 0;
  set(view, html`${sourceBar(d)}<div class="grid2">${f ? card(t('ag.cost'), html`<div id="c1"></div>`) : ''}${card(t('ag.units'), html`<div id="c2"></div>`)}</div>
    ${card(t('nav.aging'), html`<div class="table-wrap"><table><thead><tr><th>${t('col.age_bucket')}</th><th class="num">${t('ag.products')}</th><th class="num">${t('col.units')}</th>${f ? html`<th class="num">${t('col.stock_value')}</th><th class="num">${t('ag.share')}</th>` : ''}<th>${t('ag.action')}</th><th></th></tr></thead><tbody>${b.map((x, i) => html`<tr><td><b>${name(x)}</b></td><td class="num">${fmt.int(x.products)}</td><td class="num">${fmt.int(x.units)}</td>${f ? html`<td class="num">${fmt.money(x.cost)}</td><td class="num">${fmt.pct(x.share, 1)}</td>` : ''}<td class="wide">${t(`ag.a${i}`)}</td><td>${x.items.length ? button(t('show'), attr('data-bucket', i), { kind: 'small' }) : ''}</td></tr>`)}</tbody></table></div>`, { sub: t('ag.sub'), actions: exportMenu('aging') })}<div id="detail"></div>`);
  if (f) chart('#c1', { type: 'bar', labels: b.map(name), series: [{ label: `${t('col.stock_value')} (${currencyLabel()})`, data: b.map((x) => shown(x.cost)) }], format: fmt.int });
  chart('#c2', { type: 'bar', labels: b.map(name), series: [{ label: t('col.units'), data: b.map((x) => x.units) }], format: fmt.int });
  const show = (i) => {
    set('#detail', card(name(b[i]), html`<div id="list"></div>`));
    table('#list', { rows: b[i].items, search: searchItem, sort: f ? 'cost' : 'age', columns: [{ key: 'name', label: t('col.product'), cell: (m) => itemCell(m), wide: true }, { key: 'cls', label: t('col.class'), cell: (m) => cls(m.cls) }, { key: 'units', label: t('col.units'), num: true }, { key: 'age', label: t('col.age'), num: true, cell: (m) => html`${fmt.int(m.age)}${m.estimated ? html`<small class="block">${t('estimated')}</small>` : ''}` }, f && { key: 'cost', label: t('col.stock_value'), num: true, cell: (m) => fmt.money(m.cost) }] });
  };
  $$('[data-bucket]').forEach((x) => x.addEventListener('click', () => { show(Number(x.dataset.bucket)); document.querySelector('#detail').scrollIntoView({ behavior: 'smooth' }); }));
  show(open);
});
