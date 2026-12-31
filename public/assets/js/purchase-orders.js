import { $, $$, api, attr, button, can, card, changed, confirm, dialog, exportMenu, field, fmt, formDialog, html, icon, itemCell, query, run, segments, set, start, t, table, tag, toast } from './app.js';
import { orderDialog } from './po-form.js';

const TONE = { draft: 'muted', pending: 'warn', approved: 'info', partial: 'info', completed: 'ok', cancelled: 'bad' };
const ICON = { draft: 'pen', pending: 'clock', approved: 'thumbs-up', partial: 'truck', completed: 'circle-check', cancelled: 'ban' };
const status = (s) => tag(TONE[s], t(`po.st.${s}`), ICON[s]);
let only = query.get('status') ?? '';

start(async (view) => {
  const orders = await api('/purchase-orders');
  const f = can('finance.view') || can('po.receive');
  const count = (s) => orders.filter((o) => o.status === s).length;
  set(view, card(t('nav.purchase-orders'), html`${segments('status', [['', t('all')], ...Object.keys(TONE).map((s) => [s, `${t(`po.st.${s}`)} (${count(s)})`])], only)}<div id="list"></div>`, { sub: t('po.sub'), actions: can('po.create') ? button(t('po.new'), attr('id', 'new'), { ic: 'plus', kind: 'primary' }) : '' }));
  const pick = () => orders.filter((o) => !only || o.status === only);
  const grid = table('#list', { rows: pick(), search: (o) => `${o.number} ${o.supplier_name}`, sort: 'created_at', emptyText: t('po.none'), columns: [{ key: 'number', label: t('po.number'), cell: (o) => html`<button type="button" class="link" data-po="${o.id}">${o.number}</button>` }, { key: 'supplier_name', label: t('col.supplier') }, { key: 'status', label: t('status'), cell: (o) => status(o.status) },
    { key: 'units', label: t('po.received_of'), num: true, cell: (o) => html`<bdi>${fmt.int(o.received)} / ${fmt.int(o.units)}</bdi>` }, f && { key: 'total', label: t('total'), num: true, cell: (o) => fmt.store(o.total) }, { key: 'expected_date', label: t('po.expected'), cell: (o) => fmt.date(o.expected_date) }, { key: 'created_at', label: t('date'), cell: (o) => html`${fmt.date(o.created_at)}<small class="block">${o.created_by_name ?? ''}</small>` }] });
  $$('[data-status]').forEach((b) => b.addEventListener('click', () => { only = b.dataset.status; $$('[data-status]').forEach((x) => x.setAttribute('aria-pressed', x === b)); grid.update(pick()); }));
  $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-po]'); if (b) run(b, () => open(Number(b.dataset.po))); });
  $('#new')?.addEventListener('click', (e) => run(e.currentTarget, () => edit()));
  if (query.get('id')) { const id = Number(query.get('id')); query.delete('id'); await open(id); }
});

async function edit(po) {
  const [{ items }, suppliers] = await Promise.all([api('/items'), api('/suppliers')]);
  if (!suppliers.some((s) => s.active)) { toast(t('po.no_suppliers'), 'bad'); return; }
  const saved = await orderDialog(po, items, suppliers);
  if (saved) { toast(t('saved')); changed(); open(saved.id); }
}

async function open(id) {
  const po = await api(`/purchase-orders/${id}`);
  const open_ = ['approved', 'partial'].includes(po.status), acts = [];
  if (po.status === 'draft' && can('po.create')) acts.push(['edit', 'pen', ''], ['submit', 'paper-plane', 'primary']);
  if (po.status === 'pending' && can('po.create')) acts.push(['reopen', 'rotate-left', '']);
  if (po.status === 'pending' && can('po.approve')) acts.push(['approve', 'check', 'primary']);
  if (open_ && can('po.receive')) acts.push(['receive', 'truck-ramp-box', 'primary']);
  if (!['completed', 'cancelled'].includes(po.status) && can('po.approve')) acts.push(['cancel', 'ban', 'danger']);
  const act = await dialog(`${t('po.title')} ${po.number}`, html`<div class="stack"><p>${status(po.status)} <b>${po.supplier_name}</b>${po.supplier_phone ? html` · <bdi>${po.supplier_phone}</bdi>` : ''}${po.payment_terms ? ` · ${po.payment_terms}` : ''}</p><p class="muted">${t('po.meta', { user: po.created_by_name ?? '—', date: fmt.time(po.created_at) })}${po.approved_by_name ? ` · ${t('po.approved_by', { user: po.approved_by_name, date: fmt.time(po.approved_at) })}` : ''}${po.expected_date ? ` · ${t('po.expected')}: ${fmt.date(po.expected_date)}` : ''}</p>${po.notes ? html`<p>${po.notes}</p>` : ''}
    <div class="table-wrap"><table><thead><tr><th>${t('col.product')}</th><th class="num">${t('col.quantity')}</th><th class="num">${t('col.received')}</th>${po.total == null ? '' : html`<th class="num">${t('col.unit_cost')}</th><th class="num">${t('col.line_total')}</th>`}</tr></thead><tbody>${po.lines.map((l) => html`<tr><td class="wide">${itemCell(l, l.item_id)}</td><td class="num">${fmt.int(l.quantity)}</td><td class="num">${fmt.int(l.received)}</td>${po.total == null ? '' : html`<td class="num">${fmt.store(l.unit_cost)}</td><td class="num">${fmt.store(l.quantity * l.unit_cost)}</td>`}</tr>`)}</tbody>${po.total == null ? '' : html`<tfoot><tr><td>${t('total')}</td><td></td><td></td><td></td><td class="num">${fmt.store(po.total)}</td></tr></tfoot>`}</table></div>
    ${po.receipts.length ? html`<h4>${t('po.receipts')}</h4><ul class="lines">${po.receipts.map((r) => html`<li><span>${fmt.time(r.created_at)} · ${r.user_name ?? ''}</span><b>${t('units', { n: fmt.int(r.lines.reduce((n, l) => n + l.quantity, 0)) })}</b></li>`)}</ul>` : ''}
    <div class="actions end">${exportMenu('purchase-order', `&id=${po.id}`)}${acts.map(([k, ic, kind]) => button(t(`po.do_${k}`), attr('data-act', k), { ic, kind }))}</div></div>`, { wide: true, onOpen: (el, close) => $$('[data-act]', el).forEach((b) => b.addEventListener('click', () => close(b.dataset.act))) });
  if (!act) return;
  if (act === 'edit') { await edit(po); return; }
  if (act === 'receive') { await receive(po); return; }
  if (['approve', 'cancel'].includes(act) && !await confirm(t(`po.do_${act}`), t(`po.ask_${act}`, { number: po.number, money: fmt.store(po.total) }), { yes: t(`po.do_${act}`), danger: act === 'cancel' })) return;
  await run(null, async () => { await api(`/purchase-orders/${id}/${act}`, { method: 'POST' }); toast(t('saved')); changed(); });
}

async function receive(po) {
  const requestId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const open_ = po.lines.filter((l) => l.received < l.quantity);
  const saved = await formDialog(t('po.do_receive'), html`<p class="full">${icon('circle-info')} ${t('po.receive_hint')}</p>${open_.map((l) => field(`l${l.id}`, [l.name, l.variant].filter(Boolean).join(' - '), { type: 'number', value: l.quantity - l.received, attrs: html`min="0" max="${l.quantity - l.received}" step="1"`, hint: t('po.left', { n: l.quantity - l.received }) }))}${can('finance.view') ? html`<label class="check full"><input type="checkbox" name="update_cost"><span>${t('po.update_cost')}</span></label>` : ''}`,
    (v) => api(`/purchase-orders/${po.id}/receive`, { method: 'POST', body: { request_id: requestId, update_cost: v.update_cost === 'on', lines: open_.map((l) => ({ id: l.id, quantity: Number(v[`l${l.id}`]) || 0 })) } }), { yes: t('po.receive_go') });
  if (saved) { toast(t('po.received_done')); changed(); }
}
