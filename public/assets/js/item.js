import { $, ApiError, actual, api, attr, button, can, changed, cls, dialog, empty, field, fmt, forecast, formDialog, html, icon, label, reasons, safeUrl, set, stock, t, tag, thumb, toast } from './app.js';
import { COLOR, chart } from './charts.js';
import { strategies } from './recovery-view.js';

const fact = (name, value, note) => html`<div><dt>${name}</dt><dd>${value}${note ? html`<small>${note}</small>` : ''}</dd></div>`;
export const movementText = (m) => html`${t(`mv.${m.type}`)}${m.ref_id && m.ref_type !== 'import' ? html` <small>#${m.ref_id}</small>` : ''}${m.reason && m.ref_type !== 'order' ? html`<small class="block">${m.reason}</small>` : ''}`;
export const signed = (n) => html`<bdi class="${n > 0 ? 'up' : n < 0 ? 'down' : ''}">${n > 0 ? '+' : ''}${fmt.int(n)}</bdi>`;

/** The side panel with everything known about one item. */
export async function openItem(id) {
  let d;
  await dialog(t('item.title'), html`<div class="loading">${icon('spinner fa-spin')}</div>`, {
    side: true,
    onOpen: async (el, close) => {
      const body = $('.dialog-body', el);
      const load = async () => {
        try { d = await api(`/items/${id}`); } catch (err) { set(body, empty(err instanceof ApiError ? err.message : t('err.server'))); return; }
        draw(body);
      };
      body.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-do]');
        if (!b) return;
        const done = b.dataset.do === 'edit' ? await editItem(d) : b.dataset.do === 'adjust' ? await adjust(d.item) : null;
        if (done) { changed(); load(); }
      });
      el.addEventListener('recovery-saved', () => { changed(); close(); });
      await load();
    },
  });

  function draw(body) {
    const m = d.item, f = can('finance.view');
    set(body, html`<div class="item-head">${thumb(m.image)}<div><h3>${label(m)}</h3><p>${[m.sku, m.category].filter(Boolean).join(' · ')}</p><p>${cls(m.cls)} ${m.do_not_restock ? tag('muted', t('item.blocked'), 'ban') : ''} ${safeUrl(m.url) ? html`<a href="${safeUrl(m.url)}" target="_blank" rel="noopener">${t('item.in_store')}</a>` : ''}</p></div></div>
      <div class="actions">${can('inventory.request') && !m.unlimited ? button(t('adjust.title'), attr('data-do', 'adjust'), { ic: 'sliders' }) : ''}${can('items.edit') ? button(t('item.edit'), attr('data-do', 'edit'), { ic: 'pen' }) : ''}</div>
      <section class="note"><h4>${t('item.why')}</h4>${reasons(m.why)}</section>
      <h4>${t('item.stock')} ${actual()}</h4><dl class="facts">${fact(t('col.available'), stock(m))}${fact(t('col.reserved'), fmt.int(m.reserved))}${fact(t('col.incoming'), fmt.int(m.incoming))}${fact(t('col.price'), fmt.money(m.price))}${f ? html`${fact(t('col.cost'), fmt.money(m.cost), m.cost == null ? t('item.no_cost') : t(`cost_source.${m.cost_source}`))}${fact(t('col.margin'), fmt.pct(m.margin, 1))}${fact(t('col.stock_value'), fmt.money(m.stock_value))}` : ''}</dl>
      <h4>${t('item.sales')} ${actual()}</h4><dl class="facts">${[7, 30, 60, 90].map((n) => fact(t('units_n', { n }), fmt.int(m[`units_${n}`]), t('per_day', { n: fmt.num(m[`ads_${n}`]) })))}${f ? html`${fact(t('col.revenue_90'), fmt.money(m.revenue_90))}${fact(t('col.profit_90'), fmt.money(m.profit_90), m.profit_90 == null ? t('item.no_cost') : '')}` : ''}${fact(t('col.trend'), fmt.signed(m.trend))}${fact(t('col.last_sale'), fmt.date(m.last_sale))}</dl><div id="item-chart"></div>
      <h4>${t('item.plan')} ${forecast()}</h4><dl class="facts">${fact(t('col.ads'), fmt.num(m.ads), t(`conf.${m.confidence}`))}${fact(t('col.days_left'), m.days_left == null ? '—' : fmt.int(m.days_left))}${fact(t('col.stockout_date'), m.available > 0 ? fmt.date(m.stockout_date) : '—')}${fact(t('col.lead_time'), t('days', { n: m.lead_time }), m.lead_time_assumed ? t('assumed') : '')}${fact(t('col.safety_stock'), fmt.int(m.safety_stock))}${fact(t('col.reorder_point'), fmt.int(m.reorder_point))}</dl>
      <div class="plan3">${d.restock.map((r) => html`<div class="${r.restock ? 'yes' : ''}"><small>${t('days', { n: r.horizon })}</small><b>${r.restock ? t('buy_n', { n: fmt.int(r.quantity) }) : t(`dec.${r.decision}`)}</b>${r.restock ? html`<span>${t('by_date', { date: fmt.date(r.buy_by) })}</span>${f ? html`<span>${fmt.money(r.cost)}</span>` : ''}` : ''}</div>`)}</div>${reasons(d.restock[2].why)}
      ${d.recovery ? html`<h4>${t('item.recovery')} ${forecast()}</h4><div id="item-recovery"></div>` : ''}
      ${d.suppliers.length ? html`<h4>${t('nav.suppliers')}</h4><ul class="lines">${d.suppliers.map((s) => html`<li><span>${s.name} ${s.preferred ? tag('ok', t('preferred')) : ''}</span><b>${fmt.money(s.purchase_price)}</b></li>`)}</ul>` : ''}
      <h4>${t('item.moves')}</h4>${d.movements.length ? html`<ul class="lines">${d.movements.map((v) => html`<li><span>${movementText(v)}<small class="block">${fmt.time(v.created_at)}${v.user_name ? ` · ${v.user_name}` : ''}</small></span><span>${signed(v.delta || v.quantity)} <small>→ ${fmt.int(v.balance_after)}</small></span></li>`)}</ul>` : html`<p class="muted">${t('nothing')}</p>`}`);
    chart($('#item-chart', body), { type: 'bar', height: 150, labels: d.series.map((s) => fmt.short(s.period)), series: [{ label: t('units_week'), data: d.series.map((s) => s.units), color: COLOR.main }], format: fmt.int });
    if (d.recovery) strategies($('#item-recovery', body), { ...d.recovery, item: m });
  }
}

async function editItem(d) {
  const suppliers = await api('/suppliers').catch(() => []);
  const o = d.own, pref = d.suppliers.find((s) => s.preferred), f = can('finance.view');
  const n = { type: 'number', attrs: html`min="0" step="1" inputmode="numeric"` };
  const ok = await formDialog(t('item.edit'), html`${f ? field('cost', t('edit.cost', { currency: d.currency }), { type: 'number', value: o.cost, attrs: html`min="0" step="0.01"`, hint: t('edit.cost_hint') }) : ''}
    ${field('min_stock', t('col.min_stock'), { ...n, value: o.min_stock, hint: t('edit.min_hint') })}${field('lead_time_days', t('edit.lead'), { ...n, value: o.lead_time_days, hint: t('edit.default_hint') })}${field('safety_stock', t('col.safety_stock'), { ...n, value: o.safety_stock, hint: t('edit.auto_hint') })}${field('moq', t('edit.moq'), { ...n, value: o.moq })}
    ${field('supplier_id', t('edit.supplier'), { value: pref?.id ?? '', options: [['', '—'], ...suppliers.filter((s) => s.active || s.id === pref?.id).map((s) => [s.id, s.name])] })}${f ? field('purchase_price', t('edit.purchase', { currency: d.currency }), { type: 'number', value: pref?.purchase_price, attrs: html`min="0" step="0.01"` }) : ''}
    <label class="check full"><input type="checkbox" name="do_not_restock" ${o.do_not_restock ? attr('checked', '') : ''}><span>${t('edit.block')}</span></label>`,
  (v) => api(`/items/${d.item.id}`, { method: 'PUT', body: { ...v, supplier_id: Number(v.supplier_id) || null, do_not_restock: v.do_not_restock === 'on' } }));
  if (ok) toast(t('saved'));
  return ok;
}

export async function adjust(m) {
  const r = await formDialog(t('adjust.title'), html`<p class="full">${label(m)} · ${t('adjust.now', { n: fmt.int(m.available) })}</p>${field('counted', t('adjust.counted'), { type: 'number', value: m.available, required: true, attrs: html`step="1"`, hint: t('adjust.hint') })}${field('reason', t('adjust.reason'), { required: true, attrs: html`maxlength="300" list="adjust-reasons"` })}<datalist id="adjust-reasons">${['count', 'damaged', 'lost', 'found', 'returned'].map((k) => html`<option value="${t(`adjust.r_${k}`)}">`)}</datalist>`,
    (v) => {
      const delta = Number(v.counted) - m.available;
      if (!delta) throw new ApiError('no_change', {});
      return api('/stock-requests', { method: 'POST', body: { item_id: m.id, delta, reason: v.reason } });
    });
  if (r) toast(t(r.status === 'approved' ? 'adjust.done' : 'adjust.waiting'));
  return r;
}
