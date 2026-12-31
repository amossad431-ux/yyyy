import { $, $$, actual, api, attr, button, can, card, cls, exportMenu, fmt, forecast, html, itemCell, kpi, lang, reasons, run, set, start, t, table, toast } from './app.js';

let open;
start(async (view, reload) => {
  const list = await api('/reports'), f = can('finance.view');
  open = list.some((r) => r.id === open) ? open : list[0]?.id;
  set(view, html`${can('export') ? card(t('rp.build'), html`<div class="actions">${['daily', 'weekly', 'monthly'].map((k) => button(t(`rep.${k}`), attr('data-build', k), { ic: 'file-circle-plus' }))}</div>`, { sub: t('rp.build_sub') }) : ''}<div id="report"></div>
    ${can('export') ? card(t('rp.exports'), html`<ul class="lines exports">${['products', 'snapshot', 'restock', 'dead-stock', 'aging', 'alerts', ...(f ? ['finance'] : [])].map((k) => html`<li><span>${t(`export.${k}`)}</span>${exportMenu(k)}</li>`)}</ul>`, { sub: t('rp.exports_sub') }) : ''}
    ${card(t('rp.archive'), html`<div id="list"></div>`)}`);
  table('#list', { rows: list, sort: 'period_end', emptyText: t('rp.none'), columns: [{ key: 'type', label: t('rp.type'), cell: (r) => html`<button type="button" class="link" data-report="${r.id}">${t(`rep.${r.type}`)}</button>` }, { key: 'period_end', label: t('rp.period'), cell: (r) => html`${r.period_start === r.period_end ? fmt.date(r.period_end) : `${fmt.date(r.period_start)} – ${fmt.date(r.period_end)}`}` }, { key: 'units', label: t('rep.units'), num: true, get: (r) => r.sales.units }, f && { key: 'revenue', label: t('rep.revenue'), num: true, get: (r) => r.sales.revenue, cell: (r) => fmt.money(r.sales.revenue) }, { key: 'created_at', label: t('rp.created'), cell: (r) => fmt.time(r.created_at) }] });
  $$('[data-build]').forEach((b) => b.addEventListener('click', () => run(b, async () => { open = (await api(`/reports/${b.dataset.build}`, { method: 'POST' })).id; toast(t('rp.ready')); await reload(); })));
  $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-report]'); if (b) run(b, async () => { open = Number(b.dataset.report); await show(); $('#report').scrollIntoView({ behavior: 'smooth' }); }); });

  async function show() {
    if (!open) return;
    const r = await api(`/reports/${open}`), s = r.sales;
    const items = (rows, cell, none = t('rep.none')) => (rows?.length ? html`<ul class="lines items">${rows.map((m) => html`<li>${m.id ? itemCell(m) : html`<span>${m.name}</span>`}<span>${cell(m)}</span></li>`)}</ul>` : html`<p class="muted">${none}</p>`);
    const part = (title, body) => html`<section><h4>${title}</h4>${body}</section>`;
    set('#report', card(`${t(`rep.${r.type}`)} · ${r.start === r.end ? fmt.date(r.end) : `${fmt.date(r.start)} – ${fmt.date(r.end)}`}`, html`<div class="kpis">${kpi({ label: t('rep.orders'), value: fmt.int(s.orders), note: t('rep.returned_n', { returned: s.returned, cancelled: s.cancelled }), ic: 'receipt' })}${kpi({ label: t('rep.units'), value: fmt.int(s.units), note: t('rep.before', { v: fmt.int(r.previous.units) }), ic: 'box-open' })}${f ? html`${kpi({ label: t('rep.revenue'), value: fmt.money(s.revenue), note: t('rep.before', { v: fmt.money(r.previous.revenue) }), ic: 'coins' })}${kpi({ label: t('rep.profit'), value: fmt.money(s.profit), note: s.profit == null ? t('an.profit_missing') : '', ic: 'sack-dollar' })}${kpi({ label: t('k.trapped'), value: fmt.money(r.capital?.trapped), ic: 'lock' })}${kpi({ label: t('rep.restock_cost'), value: fmt.money(r.restock_total?.cost), ic: 'cart-plus' })}` : ''}</div>
      <div class="grid2 parts">${part(html`${t('rep.actions')}`, items(r.actions.today, (a) => html`${a.quantity ? html`<b>${t('buy_n', { n: a.quantity })}</b>` : ''}${reasons(a.why.slice(0, 1))}`))}${part(html`${t('rep.sold')} ${actual()}`, items(r.sold.slice(0, 15), (m) => html`<b>${fmt.int(m.units)}</b>${f ? html`<small class="block">${fmt.money(m.revenue)}</small>` : ''}`))}
      ${part(html`${t('rep.stockout')} ${forecast()}`, items(r.stockout, (m) => t('days_left_n', { n: fmt.int(m.days_left) })))}${part(html`${t('rep.restock')} ${forecast()}`, items(r.restock.slice(0, 15), (m) => html`<b>${t('buy_n', { n: m.quantity })}</b><small class="block">${t('by_date', { date: fmt.date(m.buy_by) })}</small>`))}
      ${part(t('rep.new_slow'), items(r.new_slow, (m) => cls(m.cls), r.new_slow ? t('rep.none') : t('rep.no_previous')))}${part(t('rep.new_dead'), items(r.new_dead, (m) => (f ? fmt.money(m.stock_value) : fmt.int(m.available)), r.new_dead ? t('rep.none') : t('rep.no_previous')))}</div>`, { sub: t('rp.as_of', { time: fmt.time(r.as_of) }), actions: html`<a class="btn" href="/api/reports/${r.id}/pdf?lang=${lang}" download>${t('file.pdf')}</a>` }));
  }
  await show();
});
