import { $, $$, actual, api, attr, button, can, card, changed, confirm, connectFirst, currencyLabel, exportMenu, fmt, forecast, html, itemCell, kpi, noData, run, searchItem, set, shown, sourceBar, start, t, table, tag, toast } from './app.js';
import { COLOR, chart } from './charts.js';
import { strategies } from './recovery-view.js';

let level = 0;
start(async (view) => {
  const [d, decisions] = await Promise.all([api('/dead-stock'), api('/recovery')]);
  if (noData(d)) { set(view, connectFirst(d)); return; }
  const f = can('finance.view'), sc = d.scenarios, pending = decisions.filter((r) => r.status === 'pending');
  const at = (n) => d.plans.filter((p) => p.item.idle_days >= n).length;
  set(view, html`${sourceBar(d)}<div class="kpis">${kpi({ label: t('cls.dead'), value: fmt.int(d.plans.length), note: t('units', { n: fmt.int(d.plans.reduce((n, p) => n + p.units, 0)) }), ic: 'skull', tone: d.plans.length ? 'bad' : '' })}
      ${f ? html`${kpi({ label: t('k.trapped'), value: fmt.money(sc.invested), note: sc.missing_cost ? t('kpi.missing_cost', { n: sc.missing_cost }) : t('ds.formula'), ic: 'lock', tone: 'bad' })}${kpi({ label: t('ds.recover'), value: fmt.money(sc.discount.assumed.revenue), note: t('ds.if_sell', { percent: sc.items ? d.plans.find((p) => p.strategies.length)?.strategies[0].assumption : 0 }), ic: 'hand-holding-dollar' })}` : ''}
      ${d.limits.dead.map((n) => kpi({ label: t('ds.no_sale', { n }), value: fmt.int(at(n)), ic: 'calendar-xmark' }))}</div>
    ${pending.length ? card(t('ds.pending', { n: pending.length }), html`<div id="pending"></div>`, { sub: t('ds.pending_sub') }) : ''}
    ${f && sc.items ? card(t('ds.compare'), html`<div id="compare"></div>`, { sub: html`${forecast()} ${t('ds.compare_sub')}` }) : ''}
    ${card(t('ds.list'), html`<div id="list"></div>`, { sub: html`${actual()} ${t('ds.list_sub')}`, actions: exportMenu('dead-stock') })}<div id="plans"></div>
    ${decisions.length > pending.length ? card(t('ds.decisions'), html`<div id="decisions"></div>`, { sub: t('ds.decisions_sub') }) : ''}`);
  if (f && sc.items) chart('#compare', { type: 'bar', labels: ['discount', 'bundle', 'liquidation'].map((k) => t(`st.${k}`)), series: [{ label: `${t('ds.cash_back')} (${currencyLabel()})`, data: ['discount', 'bundle', 'liquidation'].map((k) => shown(sc[k].assumed.revenue)), color: COLOR.main }], format: fmt.int, height: 200 });

  const n = (key, l, get, cell) => ({ key, label: l, num: true, get, cell: cell ?? ((p) => fmt.int(get(p))) });
  const rows = () => d.plans.filter((p) => p.item.idle_days >= level);
  const grid = table('#list', { rows: rows(), search: (p) => searchItem(p.item), sort: f ? 'invested' : 'idle', emptyText: t('ds.none'), tools: html`<select id="level" aria-label="${t('filter')}"><option value="0">${t('all')}</option>${d.limits.dead.map((x) => html`<option value="${x}" ${x === level ? attr('selected', '') : ''}>${t('ds.no_sale', { n: x })}</option>`)}</select>`,
    columns: [{ key: 'name', label: t('col.product'), get: (p) => p.item.name, cell: (p) => itemCell(p.item), wide: true }, n('units', t('col.available'), (p) => p.units), f && n('cost', t('col.cost'), (p) => p.item.cost, (p) => fmt.money(p.item.cost)), n('price', t('col.price'), (p) => p.original_price, (p) => fmt.money(p.original_price)), f && n('invested', t('col.invested'), (p) => p.invested, (p) => html`<b>${fmt.money(p.invested)}</b>`),
      n('idle', t('col.idle_days'), (p) => p.item.idle_days, (p) => html`${fmt.int(p.item.idle_days)}<small class="block">${p.item.last_sale ? fmt.date(p.item.last_sale) : t('ds.never')}</small>`), n('sold', t('ds.sold'), (p) => p.item.units_90, (p) => html`<bdi>${p.item.units_30} / ${p.item.units_60} / ${p.item.units_90}</bdi>`), n('age', t('col.age'), (p) => p.item.age_days, (p) => html`${fmt.int(p.item.age_days)}${p.item.age_known ? '' : html`<small class="block">${t('estimated')}</small>`}`),
      f && n('recover', t('ds.recover'), (p) => p.strategies.find((s) => s.key === 'discount')?.assumed.revenue, (p) => fmt.money(p.strategies.find((s) => s.key === 'discount')?.assumed.revenue)), { key: 'recommended', label: t('col.strategy'), cell: (p) => (p.recommended ? button(t(`st.${p.recommended}`), attr('data-plan', p.item.id), { ic: 'wand-magic-sparkles', kind: 'small' }) : '—') }] });
  $('#level').addEventListener('change', (e) => { level = Number(e.target.value); grid.update(rows()); });
  const show = (id, scroll) => { const p = d.plans.find((x) => x.item.id === id); set('#plans', card(t('ds.plan_for', { name: [p.item.name, p.item.variant].filter(Boolean).join(' - ') }), html`<div id="plan"></div>`, { sub: forecast() })); strategies($('#plan'), p); if (scroll) $('#plans').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-plan]'); if (b) show(Number(b.dataset.plan), true); });
  $('#plans').addEventListener('recovery-saved', () => changed());
  if (d.plans.length) show(d.plans[0].item.id);

  const TONE = { pending: 'warn', approved: 'ok', rejected: 'muted' };
  const cols = [{ key: 'name', label: t('col.product'), cell: (r) => itemCell(r, r.item_id), wide: true }, { key: 'strategy', label: t('col.strategy'), cell: (r) => html`${t(`st.${r.strategy}`)}<small class="block">${r.details.with_name ?? (r.details.type ? t(`camp.${r.details.type}`) : '')}</small>` }, { key: 'price', label: t('col.price'), num: true, cell: (r) => fmt.store(r.price) }, { key: 'units', label: t('col.units'), num: true }, { key: 'loss', label: t('rec.loss'), num: true, cell: (r) => (r.loss > 0 ? tag('bad', fmt.store(r.loss), 'triangle-exclamation') : '—') }, { key: 'requested_by_name', label: t('inv.by'), cell: (r) => html`${r.requested_by_name ?? '—'}<small class="block">${fmt.time(r.created_at)}</small>` }];
  if (pending.length) table('#pending', { rows: pending, columns: [...cols, can('recovery.approve') && { key: 'do', label: '', sortable: false, cell: (r) => html`<div class="actions">${button(t('approve'), attr('data-approve', r.id), { kind: 'primary small' })}${button(t('reject'), attr('data-reject', r.id), { kind: 'small' })}</div>` }] });
  if ($('#decisions')) table('#decisions', { size: 10, rows: decisions.filter((r) => r.status !== 'pending'), columns: [...cols, { key: 'status', label: t('status'), cell: (r) => html`${tag(TONE[r.status], t(`req.${r.status}`))}<small class="block">${r.reviewed_by_name ?? ''}</small>` }] });
  $$('[data-approve],[data-reject]', view).forEach((b) => b.addEventListener('click', () => run(b, async () => {
    const r = pending.find((x) => x.id === Number(b.dataset.approve ?? b.dataset.reject)), yes = Boolean(b.dataset.approve);
    if (yes && r.loss > 0 && !await confirm(t('rec.loss_title'), t('rec.loss_ask', { money: fmt.store(r.loss) }), { yes: t('rec.loss_yes'), danger: true })) return;
    await api(`/recovery/${r.id}/${yes ? 'approve' : 'reject'}`, { method: 'POST', body: { confirm_loss: yes && r.loss > 0 } });
    toast(t('saved')); changed();
  })));
});
