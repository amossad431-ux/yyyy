import { $$, api, can, card, cls, connectFirst, exportMenu, fmt, forecast, html, itemCell, noData, query, reason, searchItem, set, sourceBar, start, stock, t, table, tag } from './app.js';
import { importButton, wireImport } from './import.js';

const klass = ['fast', 'normal', 'slow', 'dead', 'new', 'inactive'].includes(query.get('class')) ? query.get('class') : null;
const single = ['fast', 'normal', 'slow'].includes(klass);
let chosen = klass ?? '', only = query.get('filter') ?? '';

start(async (view) => {
  const d = await api('/items');
  if (noData(d)) { set(view, html`${connectFirst(d)}<div class="center">${importButton('products')}</div>`); wireImport(view); return; }
  const f = can('finance.view');
  const num = (key, l, cell, get) => ({ key, label: l, num: true, get: get ?? ((m) => m[key]), cell });
  const col = {
    product: { key: 'name', label: t('col.product'), cell: (m) => itemCell(m), wide: true }, cls: { key: 'cls', label: t('col.class'), cell: (m) => cls(m.cls) },
    available: num('available', t('col.available'), (m) => html`${stock(m)}${m.low ? html` ${tag('warn', t('low'))}` : ''}`), reserved: num('reserved', t('col.reserved'), (m) => fmt.int(m.reserved)),
    price: num('price', t('col.price'), (m) => fmt.money(m.price)), cost: f && num('cost', t('col.cost'), (m) => fmt.money(m.cost)), margin: f && num('margin', t('col.margin'), (m) => fmt.pct(m.margin, 0)),
    value: f && num('stock_value', t('col.stock_value'), (m) => fmt.money(m.stock_value)), u30: num('units_30', t('units_n', { n: 30 }), (m) => fmt.int(m.units_30)), u90: num('units_90', t('units_n', { n: 90 }), (m) => fmt.int(m.units_90)),
    ads: num('ads', t('col.ads'), (m) => fmt.num(m.ads)), left: num('days_left', t('col.days_left'), (m) => fmt.int(m.days_left)), revenue: f && num('revenue_90', t('col.revenue_90'), (m) => fmt.money(m.revenue_90)),
    trend: num('trend', t('col.trend'), (m) => html`<bdi class="${m.trend > 0 ? 'up' : m.trend < 0 ? 'down' : ''}">${fmt.signed(m.trend)}</bdi>`), turnover: num('turnover', t('col.turnover'), (m) => fmt.num(m.turnover, 1)),
    restock: num('restock', t('col.recommended'), (m) => (m.restock ? html`<b>${fmt.int(m.restock)}</b>` : '—')), last: { key: 'last_sale', label: t('col.last_sale'), cell: (m) => fmt.date(m.last_sale) },
    why: { key: 'why', label: t('col.why'), sortable: false, wide: true, cell: (m) => html`<small>${m.why.map((w) => reason(w)).join(' ')}</small>` },
  };
  const sets = {
    fast: [col.product, col.u30, col.ads, col.available, col.left, col.revenue, col.margin, col.restock, col.why], normal: [col.product, col.u90, col.ads, col.available, col.left, col.trend, col.why],
    slow: [col.product, col.u90, col.available, col.left, col.turnover, col.trend, col.value, col.last, col.why],
  };
  const pick = () => d.items.filter((m) => (!chosen || m.cls === chosen) && (!only || (only === 'out' ? !m.unlimited && m.available <= 0 : only === 'low' ? m.low : m.cost == null)));
  const select = (name, options, value) => html`<select data-filter="${name}" aria-label="${t('filter')}">${options.map(([v, l]) => (v === value ? html`<option value="${v}" selected>${l}</option>` : html`<option value="${v}">${l}</option>`))}</select>`;
  const filters = single ? '' : html`${select('class', [['', t('all_classes')], ...['fast', 'normal', 'slow', 'dead', 'new', 'inactive'].map((c) => [c, t(`cls.${c}`)])], chosen)}${select('only', [['', t('all_stock')], ['low', t('kpi.low')], ['out', t('kpi.out')], ...(f ? [['no_cost', t('only_no_cost')]] : [])], only)}`;
  set(view, html`${sourceBar(d)}${card(t(single ? `nav.${klass}` : 'nav.products'), html`<div id="list"></div>`, { sub: single ? html`${t(`intro.${klass}`)}${klass === 'fast' ? forecast() : ''}` : t('intro.products'), actions: html`${single ? '' : importButton('products')}${exportMenu('products')}` })}`);
  const grid = table('#list', { columns: sets[klass] ?? [col.product, col.cls, col.available, col.reserved, col.price, col.cost, col.margin, col.u30, col.left, col.last], rows: pick(), search: searchItem, sort: klass === 'slow' ? 'stock_value' : klass === 'normal' ? 'units_90' : 'units_30', tools: filters });
  $$('[data-filter]').forEach((s) => s.addEventListener('change', () => { if (s.dataset.filter === 'class') chosen = s.value; else only = s.value; grid.update(pick()); }));
  wireImport(view);
});
