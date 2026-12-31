import { $, $$, api, attr, button, can, card, changed, connectFirst, exportMenu, fmt, html, icon, itemCell, kpi, label, noData, run, searchItem, set, sourceBar, start, t, table, tag, toast } from './app.js';
import { importButton, wireImport } from './import.js';
import { adjust, movementText, signed } from './item.js';

const TONE = { pending: 'warn', approved: 'ok', rejected: 'muted' };

start(async (view) => {
  const [d, requests, moves] = await Promise.all([api('/items'), api('/stock-requests'), api('/movements')]);
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const total = (k) => d.items.reduce((n, m) => n + (m.unlimited ? 0 : Math.max(m[k], 0)), 0), pending = requests.filter((r) => r.status === 'pending');
  set(view, html`${sourceBar(d)}<div class="kpis">${kpi({ label: t('col.available'), value: fmt.int(total('available')), note: t('inv.available_note'), ic: 'cubes' })}${kpi({ label: t('col.reserved'), value: fmt.int(total('reserved')), note: t('inv.reserved_note'), ic: 'lock' })}${kpi({ label: t('col.on_hand'), value: fmt.int(total('available') + total('reserved')), note: t('inv.on_hand_note'), ic: 'warehouse' })}${kpi({ label: t('col.incoming'), value: fmt.int(total('incoming')), note: t('inv.incoming_note'), ic: 'truck' })}</div>
    ${pending.length ? card(t('inv.pending', { n: pending.length }), html`<div id="requests"></div>`, { sub: t('inv.pending_sub') }) : ''}
    ${card(t('inv.levels'), html`<div id="levels"></div>`, { actions: html`${importButton('stock')}${exportMenu('snapshot')}` })}
    ${card(t('inv.ledger'), html`<div class="table-tools"><select id="type" aria-label="${t('filter')}"><option value="">${t('inv.all_types')}</option>${['opening', 'sale', 'sale_reversal', 'salla_sync', 'receipt', 'adjustment'].map((k) => html`<option value="${k}">${t(`mv.${k}`)}</option>`)}</select></div><div id="ledger"></div>`, { sub: t('inv.ledger_sub') })}
    ${requests.length > pending.length ? card(t('inv.history'), html`<div id="history"></div>`) : ''}`);

  const reqCols = [{ key: 'name', label: t('col.product'), cell: (r) => itemCell(r, r.item_id), wide: true }, { key: 'delta', label: t('inv.change'), num: true, cell: (r) => html`${signed(r.delta)}` }, { key: 'reason', label: t('adjust.reason') }, { key: 'requested_by_name', label: t('inv.by'), cell: (r) => html`${r.requested_by_name ?? '—'}<small class="block">${fmt.time(r.created_at)}</small>` }];
  if (pending.length) table('#requests', { rows: pending, columns: [...reqCols, can('inventory.approve') && { key: 'do', label: '', sortable: false, cell: (r) => html`<div class="actions">${button(t('approve'), attr('data-approve', r.id), { kind: 'primary small' })}${button(t('reject'), attr('data-reject', r.id), { kind: 'small' })}</div>` }] });
  if ($('#history')) table('#history', { size: 10, rows: requests.filter((r) => r.status !== 'pending'), columns: [...reqCols, { key: 'status', label: t('status'), cell: (r) => html`${tag(TONE[r.status], t(`req.${r.status}`))}<small class="block">${r.reviewed_by_name ?? ''}</small>` }] });
  $$('[data-approve],[data-reject]').forEach((b) => b.addEventListener('click', () => run(b, async () => { await api(`/stock-requests/${b.dataset.approve ?? b.dataset.reject}/${b.dataset.approve ? 'approve' : 'reject'}`, { method: 'POST' }); toast(t('saved')); changed(); })));

  const n = (key, l) => ({ key, label: l, num: true, cell: (m) => (m.unlimited && ['available', 'on_hand'].includes(key) ? '∞' : fmt.int(m[key])) });
  table('#levels', { rows: d.items, search: searchItem, sort: 'available', columns: [{ key: 'name', label: t('col.product'), cell: (m) => itemCell(m), wide: true }, n('on_hand', t('col.on_hand')), n('reserved', t('col.reserved')), n('available', t('col.available')), n('incoming', t('col.incoming')), n('min_stock', t('col.min_stock')), n('reorder_point', t('col.reorder_point')), can('inventory.request') && { key: 'do', label: '', sortable: false, cell: (m) => (m.unlimited ? '' : button(t('adjust.short'), attr('data-adjust', m.id), { ic: 'sliders', kind: 'small' })) }] });
  $('#levels').addEventListener('click', async (e) => { const b = e.target.closest('[data-adjust]'); if (b && await adjust(d.items.find((m) => m.id === Number(b.dataset.adjust)))) changed(); });

  let list = moves;
  const ledger = () => {
    set('#ledger', list.length ? html`<div class="table-wrap"><table><thead><tr><th>${t('date')}</th><th>${t('col.product')}</th><th>${t('inv.event')}</th><th class="num">${t('col.quantity')}</th><th class="num">${t('inv.change')}</th><th class="num">${t('inv.balance')}</th><th>${t('inv.source')}</th></tr></thead><tbody>${list.map((m) => html`<tr><td>${fmt.time(m.created_at)}</td><td class="wide"><button type="button" class="link" data-item="${m.item_id}">${label(m)}</button><small class="block">${m.sku ?? ''}</small></td><td>${movementText(m)}</td><td class="num">${signed(m.quantity)}</td><td class="num">${m.delta || !m.quantity ? signed(m.delta) : html`<small title="${t('inv.zero_hint')}">${t('inv.by_salla')}</small>`}</td><td class="num">${fmt.int(m.balance_after)}</td><td>${t(`source.${m.source}`)}<small class="block">${m.user_name ?? ''}</small></td></tr>`)}</tbody></table></div>${list.length % 100 === 0 ? button(t('load_more'), attr('id', 'more')) : ''}` : html`<div class="empty small">${icon('inbox')}<p>${t('nothing')}</p></div>`);
    $('#more')?.addEventListener('click', (e) => run(e.currentTarget, async () => { list = [...list, ...await api(`/movements?type=${$('#type').value}&before=${list.at(-1).id}`)]; ledger(); }));
  };
  $('#type').addEventListener('change', async (e) => { list = await api(`/movements?type=${e.target.value}`); ledger(); });
  ledger();
  wireImport(view);
});
