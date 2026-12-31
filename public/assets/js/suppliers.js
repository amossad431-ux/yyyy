import { $, $$, api, attr, button, can, card, changed, dialog, field, fmt, formDialog, html, icon, run, set, start, t, table, tag, toast } from './app.js';
import { importButton, wireImport } from './import.js';

const edit = (s) => formDialog(t(s ? 'sup.edit' : 'sup.new'), html`${field('name', t('col.supplier'), { value: s?.name, required: true })}${field('contact_name', t('sup.contact'), { value: s?.contact_name })}${field('email', t('email'), { type: 'email', value: s?.email })}${field('phone', t('phone'), { type: 'tel', value: s?.phone })}
  ${field('lead_time_days', t('sup.lead'), { type: 'number', value: s?.lead_time_days, attrs: html`min="0" step="1"`, hint: t('sup.lead_hint') })}${field('moq', t('sup.moq'), { type: 'number', value: s?.moq, attrs: html`min="0" step="1"` })}${field('payment_terms', t('sup.terms'), { value: s?.payment_terms })}${field('address', t('sup.address'), { value: s?.address })}${field('notes', t('notes'), { type: 'textarea', value: s?.notes, full: true })}
  ${s ? html`<label class="check full"><input type="checkbox" name="active" ${s.active ? attr('checked', '') : ''}><span>${t('sup.active')}</span></label>` : ''}`,
(v) => api(`/suppliers${s ? `/${s.id}` : ''}`, { method: s ? 'PUT' : 'POST', body: { ...v, active: s ? v.active === 'on' : true } }));

start(async (view) => {
  const list = await api('/suppliers'), can_ = can('suppliers.edit');
  set(view, card(t('nav.suppliers'), html`<div id="list"></div>`, { sub: t('sup.sub'), actions: html`${importButton('suppliers')}${can_ ? button(t('sup.new'), attr('id', 'new'), { ic: 'plus', kind: 'primary' }) : ''}` }));
  table('#list', { rows: list, search: (s) => [s.name, s.contact_name, s.email, s.phone].join(' '), sort: 'name', dir: 1, emptyText: t('sup.none'), columns: [{ key: 'name', label: t('col.supplier'), cell: (s) => html`<button type="button" class="link" data-supplier="${s.id}">${s.name}</button>${s.active ? '' : tag('muted', t('sup.inactive'))}<small class="block">${s.contact_name ?? ''}</small>` },
    { key: 'phone', label: t('sup.contact'), cell: (s) => html`<bdi>${s.phone ?? ''}</bdi><small class="block"><bdi>${s.email ?? ''}</bdi></small>` }, { key: 'items', label: t('sup.products'), num: true }, { key: 'lead_time_days', label: t('sup.lead'), num: true, cell: (s) => html`${s.lead_time_days ?? '—'}${s.actual_days != null ? html`<small class="block">${t('sup.actual', { n: s.actual_days })}</small>` : ''}` },
    { key: 'moq', label: t('sup.moq'), num: true }, { key: 'payment_terms', label: t('sup.terms') }, { key: 'orders', label: t('sup.orders'), num: true, cell: (s) => html`${fmt.int(s.orders)}<small class="block">${s.total_spent != null ? fmt.store(s.total_spent, 0) : ''}</small>` }, { key: 'last_order', label: t('sup.last'), cell: (s) => fmt.date(s.last_order) }] });
  $('#new')?.addEventListener('click', async () => { if (await edit()) { toast(t('saved')); changed(); } });
  $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-supplier]'); if (b) run(b, () => open(Number(b.dataset.supplier))); });
  wireImport(view);
});

async function open(id) {
  const [s, { items }] = await Promise.all([api(`/suppliers/${id}`), api('/items')]), can_ = can('suppliers.edit');
  const act = await dialog(s.name, html`<div class="stack"><p>${[s.contact_name, s.address].filter(Boolean).join(' · ')}</p><p><bdi>${s.phone ?? ''}</bdi> <bdi>${s.email ?? ''}</bdi></p>${s.payment_terms ? html`<p>${t('sup.terms')}: ${s.payment_terms}</p>` : ''}${s.notes ? html`<p>${s.notes}</p>` : ''}
    <h4>${t('sup.products')} (${s.products.length})</h4>${s.products.length ? html`<div class="table-wrap short"><table><thead><tr><th>${t('col.product')}</th><th class="num">${t('col.available')}</th><th class="num">${t('col.purchase_price')}</th><th class="num">MOQ</th><th></th></tr></thead><tbody>${s.products.map((p) => html`<tr><td class="wide">${[p.name, p.variant].filter(Boolean).join(' - ')} ${p.preferred ? tag('ok', t('preferred')) : ''}<small class="block">${p.sku ?? ''}</small></td><td class="num">${fmt.int(p.available)}</td><td class="num">${fmt.store(p.purchase_price)}</td><td class="num">${p.moq ?? '—'}</td><td>${can_ ? button(t('edit'), attr('data-price', p.item_id), { kind: 'small' }) : ''}</td></tr>`)}</tbody></table></div>` : html`<p class="muted">${t('nothing')}</p>`}
    ${can_ ? html`<label class="field"><span>${t('sup.add_product')}</span><input id="add" list="sup-items" placeholder="${t('search')}" autocomplete="off"><datalist id="sup-items">${items.map((m) => html`<option value="${[m.name, m.variant].filter(Boolean).join(' - ')} #${m.id}">`)}</datalist></label>` : ''}
    <h4>${t('sup.history')}</h4>${s.orders.length ? html`<ul class="lines">${s.orders.map((o) => html`<li><span><a href="/purchase-orders.html?id=${o.id}">${o.number}</a> ${t(`po.st.${o.status}`)} <small>${fmt.date(o.created_at)}</small></span><b>${o.total == null ? '' : fmt.store(o.total)}</b></li>`)}</ul>` : html`<p class="muted">${t('po.none')}</p>`}
    ${can_ ? html`<div class="actions end">${button(t('sup.edit'), attr('data-act', 'edit'), { ic: 'pen' })}</div>` : ''}</div>`, {
    wide: true,
    onOpen: (el, close) => {
      $('[data-act]', el)?.addEventListener('click', () => close({ edit: true }));
      $$('[data-price]', el).forEach((b) => b.addEventListener('click', () => close({ item: s.products.find((p) => p.item_id === Number(b.dataset.price)) })));
      $('#add', el)?.addEventListener('input', (e) => { const m = items.find((x) => x.id === Number(/#(\d+)$/.exec(e.target.value)?.[1])); if (m) close({ item: { item_id: m.id, name: m.name, variant: m.variant, purchase_price: m.purchase_price } }); });
    },
  });
  if (!act) return;
  const saved = act.edit ? await edit(s) : await formDialog([act.item.name, act.item.variant].filter(Boolean).join(' - '), html`${field('purchase_price', t('col.purchase_price'), { type: 'number', value: act.item.purchase_price, attrs: html`min="0" step="0.01"`, hint: t('rec.store_currency') })}${field('moq', 'MOQ', { type: 'number', value: act.item.moq, attrs: html`min="0" step="1"` })}<p class="full">${icon('circle-info')} ${t('sup.price_hint')}</p>`, (v) => api(`/suppliers/${id}/items/${act.item.item_id}`, { method: 'PUT', body: v }));
  if (saved) { toast(t('saved')); changed(); }
  if (!act.edit) open(id);
}
