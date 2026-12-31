import { $, $$, api, attr, button, can, card, changed, connectFirst, exportMenu, fmt, forecast, html, itemCell, noData, prio, reasons, run, searchItem, segments, set, sourceBar, start, t, table, tag, toast } from './app.js';

let level = '', status = 'open';
const RANK = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
start(async (view) => {
  const d = await api('/alerts');
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const count = (p) => d.alerts.filter((a) => a.priority === p && a.status === 'open').length, edit = can('alerts.manage');
  set(view, html`${sourceBar(d)}${card(t('nav.alerts'), html`<div class="toolbar">${segments('level', [['', t('all')], ...[...RANK].reverse().map((p) => [p, `${t(`prio.${p}`)} (${count(p)})`])], level)}${segments('state', [['open', t('al.open')], ['acknowledged', t('al.seen')]], status)}</div><div id="list"></div>`, { sub: html`${t('al.sub')} ${forecast()}`, actions: html`${edit ? html`${button(t('al.ack'), attr('id', 'ack'), { ic: 'check-double' })}${button(t('al.refresh'), attr('id', 'refresh'), { ic: 'rotate' })}` : ''}${exportMenu('alerts')}` })}`);
  const rows = () => d.alerts.filter((a) => (!level || a.priority === level) && a.status === status);
  const n = (key, l, cell) => ({ key, label: l, num: true, get: (a) => a.data[key], cell: cell ?? ((a) => fmt.int(a.data[key])) });
  const grid = table('#list', { rows: rows(), search: searchItem, select: edit ? (a) => a.id : undefined, emptyText: t('al.none'), columns: [{ key: 'priority', label: t('col.priority'), get: (a) => RANK.indexOf(a.priority), cell: (a) => prio(a.priority) }, { key: 'name', label: t('col.product'), cell: (a) => itemCell(a, a.item_id), wide: true }, { key: 'why', label: t('col.why'), sortable: false, wide: true, cell: (a) => reasons(a.triggers) },
    n('on_hand', t('col.on_hand')), n('reserved', t('col.reserved')), n('available', t('col.available')), n('ads', t('col.ads'), (a) => fmt.num(a.data.ads)), { key: 'stockout_date', label: t('col.stockout_date'), get: (a) => a.data.stockout_date, cell: (a) => (a.data.available <= 0 ? tag('bad', t('rs.already_out')) : fmt.date(a.data.stockout_date)) }, n('quantity', t('col.recommended'), (a) => (a.data.quantity ? html`<b>${fmt.int(a.data.quantity)}</b>` : '—'))] });
  $$('[data-level]').forEach((b) => b.addEventListener('click', () => { level = b.dataset.level; $$('[data-level]').forEach((x) => x.setAttribute('aria-pressed', x === b)); grid.update(rows()); }));
  $$('[data-state]').forEach((b) => b.addEventListener('click', () => { status = b.dataset.state; $$('[data-state]').forEach((x) => x.setAttribute('aria-pressed', x === b)); if ($('#ack')) $('#ack').hidden = status !== 'open'; grid.update(rows()); }));
  if ($('#ack')) $('#ack').hidden = status !== 'open';
  $('#ack')?.addEventListener('click', (e) => run(e.currentTarget, async () => { const ids = grid.picked().size ? [...grid.picked()] : rows().map((a) => a.id); const r = await api('/alerts/acknowledge', { method: 'POST', body: { ids } }); toast(t('al.acked', { n: r.count })); changed(); }));
  $('#refresh')?.addEventListener('click', (e) => run(e.currentTarget, async () => { await api('/alerts/refresh', { method: 'POST' }); toast(t('al.refreshed')); changed(); }));
});
