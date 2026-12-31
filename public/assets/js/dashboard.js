import { $$, actual, api, can, card, cls, connectFirst, currencyLabel, empty, fmt, html, icon, itemCell, kpi, label, noData, reasons, segments, set, shown, sourceBar, start, t } from './app.js';
import { COLOR, chart } from './charts.js';

const TABS = [['today', 'fire'], ['week', 'cart-plus'], ['monitor', 'eye'], ['clearance', 'tags'], ['stop', 'ban']];
let tab = 'today', unit = 'day';

start(async (view) => {
  const d = await api('/overview');
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const s = d.summary, f = can('finance.view'), c = s.classes;
  const cost = s.missing_cost ? t('kpi.missing_cost', { n: s.missing_cost }) : t('kpi.at_cost');
  set(view, html`${sourceBar(d)}
    <div class="kpis four">
      ${kpi({ label: t('kpi.products'), value: fmt.int(s.products), note: t('kpi.items', { n: fmt.int(s.items) }), ic: 'boxes-stacked', href: '/products.html' })}
      ${kpi({ label: t('kpi.units'), value: fmt.int(s.units), note: t('kpi.reserved', { n: fmt.int(s.reserved_units) }), ic: 'cubes', href: '/inventory.html' })}
      ${f ? html`${kpi({ label: t('k.cost_value'), value: fmt.money(s.cost_value), note: cost, ic: 'coins', href: '/finance.html' })}${kpi({ label: t('k.sales_value'), value: fmt.money(s.sales_value), note: t('kpi.if_sold'), ic: 'tags', href: '/finance.html' })}
      ${kpi({ label: t('kpi.invested'), value: fmt.money(s.cost_value + s.incoming_value), note: t('kpi.incoming', { money: fmt.money(s.incoming_value) }), ic: 'sack-dollar', href: '/finance.html' })}` : ''}
      ${kpi({ label: t('kpi.low'), value: fmt.int(s.low_stock), ic: 'battery-quarter', tone: s.low_stock ? 'warn' : '', href: '/alerts.html' })}
      ${kpi({ label: t('kpi.out'), value: fmt.int(s.out_of_stock), ic: 'circle-xmark', tone: s.out_of_stock ? 'bad' : '', href: '/products.html?filter=out' })}
      ${['fast', 'normal', 'slow'].map((k) => kpi({ label: t(`cls.${k}`), value: fmt.int(c[k].items), note: f ? fmt.money(c[k].capital) : t('units', { n: fmt.int(c[k].units) }), ic: { fast: 'bolt', normal: 'arrow-trend-up', slow: 'hourglass-half' }[k], href: `/products.html?class=${k}` }))}
      ${kpi({ label: t('cls.dead'), value: fmt.int(c.dead.items), note: t('units', { n: fmt.int(c.dead.units) }), ic: 'skull', tone: c.dead.items ? 'bad' : '', href: '/dead-stock.html' })}
      ${f ? kpi({ label: t('k.trapped'), value: fmt.money(s.trapped), note: s.cost_value ? t('kpi.share', { percent: fmt.pct((s.trapped / s.cost_value) * 100) }) : '', ic: 'lock', tone: s.trapped ? 'bad' : '', href: '/dead-stock.html' }) : ''}
    </div>
    ${card(t('actions.title'), html`<div class="tabs" role="tablist">${TABS.map(([k, ic]) => html`<button type="button" role="tab" data-tab="${k}" aria-selected="${String(k === tab)}">${icon(ic)}${t(`act.${k}`)}<em>${d.actions[k].length}</em></button>`)}</div><div id="actions"></div>`, { sub: t('actions.sub', { date: fmt.date(d.today) }) })}
    ${card(t('chart.sales'), html`<div id="c-sales"></div>`, { sub: html`${actual()} ${t('yesterday', { units: fmt.int(d.yesterday.units) })}${f ? ` · ${fmt.money(d.yesterday.revenue)}` : ''}`, actions: segments('unit', [['day', t('daily')], ['week', t('weekly')], ['month', t('monthly')]], unit) })}
    <div class="grid2">${card(t('chart.top'), html`<div id="c-top"></div>`, { sub: t('last_days', { n: 30 }) })}${card(t('chart.classes'), html`<div id="c-classes"></div>`, { sub: t(f ? 'chart.classes_sub' : 'chart.classes_units') })}
    ${f ? card(t('chart.value'), html`<div id="c-value"></div>`, { sub: t('chart.value_sub') }) : ''}${card(t('chart.movement'), html`<div id="c-movement"></div>`, { sub: t('last_days', { n: 30 }) })}
    ${card(t('chart.aging'), html`<div id="c-aging"></div>`, { sub: html`<a href="/aging.html">${t('nav.aging')}</a>` })}</div>`);

  const actions = () => {
    const list = d.actions[tab], href = { today: '/restock.html?days=7', week: '/restock.html?days=7', monitor: '/products.html?class=slow', clearance: '/dead-stock.html', stop: '/restock.html?tab=skip' }[tab];
    set('#actions', list.length ? html`<p class="muted">${t(`act.${tab}_hint`)}</p><ul class="action-list">${list.slice(0, 6).map((a) => html`<li>${itemCell(a)}<div>${reasons(a.why)}</div><div class="impact">${a.quantity ? html`<b>${t('buy_n', { n: fmt.int(a.quantity) })}</b>` : a.strategy ? html`<b>${t(`st.${a.strategy}`)}${a.percent ? ` ${a.percent}%` : ''}</b>` : cls(a.cls)}${f && a.impact ? html`<small>${t(`imp.${a.impact.k}`)}: ${fmt.money(a.impact.money)}</small>` : ''}${f && a.cost != null ? html`<small>${t('col.order_cost')}: ${fmt.money(a.cost)}</small>` : ''}</div></li>`)}</ul>${list.length > 6 ? html`<a class="more" href="${href}">${t('see_all', { n: list.length })}</a>` : ''}` : empty(t(`act.${tab}_none`), 'circle-check'));
  };
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; $$('[data-tab]').forEach((x) => x.setAttribute('aria-selected', x === b)); actions(); }));
  actions();

  const drawSales = async () => {
    const g = await api(`/charts?unit=${unit}`);
    const name = (r) => (g.unit === 'month' ? fmt.month(r.period) : fmt.short(r.period));
    chart('#c-sales', { type: g.unit === 'day' ? 'line' : 'bar', labels: g.sales.map(name), series: [f ? { label: `${t('col.revenue')} (${currencyLabel()})`, data: g.sales.map((r) => shown(r.revenue)) } : { label: t('col.units'), data: g.sales.map((r) => r.units) }], format: fmt.int });
    return g;
  };
  $$('[data-unit]').forEach((b) => b.addEventListener('click', () => { unit = b.dataset.unit; $$('[data-unit]').forEach((x) => x.setAttribute('aria-pressed', x === b)); drawSales(); }));
  const g = await drawSales();
  chart('#c-top', { type: 'hbar', height: 280, labels: d.top.map(label), series: [{ label: t('col.units'), data: d.top.map((m) => m.units_30) }], format: fmt.int });
  const keys = ['fast', 'normal', 'slow', 'dead', 'new'];
  chart('#c-classes', { type: 'hbar', height: 280, labels: keys.map((k) => `${t(`cls.${k}`)} (${c[k].items})`), series: [f ? { label: `${t('kpi.capital')} (${currencyLabel()})`, data: keys.map((k) => shown(c[k].capital)) } : { label: t('col.units'), data: keys.map((k) => c[k].units) }], format: fmt.int });
  if (f) chart('#c-value', { type: 'line', labels: g.value.map((r) => fmt.short(r.day)), series: [{ label: `${t('k.cost_value')} (${currencyLabel()})`, data: g.value.map((r) => shown(r.cost)) }], format: fmt.int });
  chart('#c-movement', { type: 'bar', labels: g.movement.map((r) => fmt.short(r.day)), series: [{ label: t('units_in'), data: g.movement.map((r) => r.units_in), color: COLOR.main }, { label: t('units_out'), data: g.movement.map((r) => r.units_out), color: COLOR.orange }], format: fmt.int });
  chart('#c-aging', { type: 'bar', labels: d.aging.map((b) => t('bucket', { from: b.from, to: b.to ?? '' })), series: [f ? { label: `${t('col.stock_value')} (${currencyLabel()})`, data: d.aging.map((b) => shown(b.cost)) } : { label: t('col.units'), data: d.aging.map((b) => b.units) }], format: fmt.int });
});
