import { T, reason as reasonText } from './i18n.js';

// ---- language ----
const params = new URLSearchParams(location.search);
export let lang = ['ar', 'en'].includes(localStorage.getItem('lang')) ? localStorage.getItem('lang') : document.documentElement.lang || 'ar';
export const rtl = () => lang === 'ar';
export const t = (key, p) => T(lang, key, p);
export function setLang(value, reload = true) {
  lang = value;
  localStorage.setItem('lang', value);
  if (reload) location.reload();
}
const applyLang = () => { document.documentElement.lang = lang; document.documentElement.dir = rtl() ? 'rtl' : 'ltr'; };
applyLang();

// ---- safe templates: everything put into html`` is escaped unless it is html`` itself ----
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const put = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(put).join('') : v == null || v === false || v === true ? '' : String(v).replace(/[&<>"']/g, (c) => MAP[c]));
export const html = (parts, ...values) => new Raw(parts.reduce((s, p, i) => s + put(values[i - 1]) + p));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const set = (el, content) => { (typeof el === 'string' ? $(el) : el).innerHTML = put(content); };
export const icon = (name) => html`<i class="fa-solid fa-${name}" aria-hidden="true"></i>`;
/** A link target from store data: only web addresses. */
export const safeUrl = (u) => (/^https?:\/\//i.test(u ?? '') ? u : '');

// ---- server ----
export class ApiError extends Error { constructor(code, p, status) { super(t(`err.${code}`, p)); this.code = code; this.params = p; this.status = status; } }
export async function api(path, { method = 'GET', body, raw } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: { 'x-requested-with': 'ssm', ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  } catch { throw new ApiError('offline', {}, 0); }
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && json.error === 'login_required') { location.href = `/index.html?next=${encodeURIComponent(location.pathname + location.search)}`; return new Promise(() => {}); }
  if (!res.ok) throw new ApiError(json.error ?? 'server', json.params ?? {}, res.status);
  return json;
}

// ---- numbers and dates ----
export let session;
export const can = (p) => session?.permissions?.includes('*') || session?.permissions?.includes(p) || false;
const locale = () => (lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US');
const nf = {};
const nb = (s) => s.replace(/ /g, '\u00a0'); // dates stay on one line
const num = (v, d) => (v < 0 ? '\u200e' : '') + (nf[`${lang}${d}`] ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: d })).format(v);
export const fmt = {
  int: (v) => (v == null ? '—' : num(Math.round(v), 0)),
  num: (v, d = 2) => (v == null ? '—' : num(v, d)),
  pct: (v, d = 0) => (v == null ? '—' : `${num(v, d)}%`),
  signed: (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${num(v, 0)}%`),
  /** Store amounts, shown in the display currency when one is set. */
  money: (v, d) => { if (v == null) return '—'; const x = v * rate(); return `${num(x, d ?? (Math.abs(x) < 100 ? 2 : 0))} ${symbol()}`; },
  /** Store amounts in the store's own currency, for prices people type or act on. */
  store: (v, d = 2) => (v == null ? '—' : `${num(v, d)} ${sym(session?.currency ?? 'SAR')}`),
  date: (v) => (v ? nb(new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: String(v).length === 10 ? 'UTC' : undefined }).format(new Date(v))) : '—'),
  short: (v) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(v)),
  month: (v) => new Intl.DateTimeFormat(locale(), { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(v)),
  time: (v) => (v ? nb(new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(v))) : '—'),
};
const converted = () => session?.display_currency && session.display_currency !== session.currency;
const rate = () => (converted() ? session.display_rate : 1);
const sym = (c) => (lang === 'ar' ? { SAR: 'ر.س', EGP: 'ج.م', AED: 'د.إ', KWD: 'د.ك', USD: 'دولار' }[c] ?? c : c);
const symbol = () => sym(converted() ? session.display_currency : session?.currency ?? 'SAR');
export const currencyLabel = () => symbol();
export const shown = (v) => (v == null ? null : v * rate());
export const reason = (r) => reasonText(lang, r.p?.date ? { ...r, p: { ...r.p, date: fmt.date(r.p.date) } } : r, (v) => fmt.money(v));
export const reasons = (list) => html`<ul class="reasons">${(list ?? []).map((r) => html`<li>${reason(r)}</li>`)}</ul>`;

// ---- small pieces ----
export const label = (m) => [m.name, m.variant].filter(Boolean).join(' - ');
const CLS = { fast: 'bolt', normal: 'check', slow: 'hourglass-half', dead: 'skull', new: 'seedling', inactive: 'moon' };
export const cls = (c) => html`<span class="tag c-${c}">${icon(CLS[c])}${t(`cls.${c}`)}</span>`;
const PRIO = { CRITICAL: 'circle-exclamation', HIGH: 'triangle-exclamation', MEDIUM: 'bell', LOW: 'circle-info' };
export const prio = (p) => html`<span class="tag p-${p}">${icon(PRIO[p])}${t(`prio.${p}`)}</span>`;
export const tag = (tone, text, ic) => html`<span class="tag s-${tone}">${ic ? icon(ic) : ''}${text}</span>`;
export const thumb = (src) => (safeUrl(src) ? html`<img class="thumb" src="${safeUrl(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : html`<span class="thumb none">${icon('box')}</span>`);
/** Product cell: opens the item panel. */
export const itemCell = (m, id = m.id) => html`<button type="button" class="item" data-item="${id}">${thumb(m.image)}<span><b>${m.name}</b><small>${[m.variant, m.sku].filter(Boolean).join(' · ') || t('no_sku')}</small></span></button>`;
export const stock = (m) => (m.unlimited ? '∞' : fmt.int(m.available));
export const empty = (text, ic = 'inbox') => html`<div class="empty">${icon(ic)}<p>${text}</p></div>`;
export const kpi = ({ label: l, value, note, tone = '', ic, href }) => html`<${new Raw(href ? 'a' : 'div')} class="kpi ${tone}" ${href ? html`href="${href}"` : ''}><span class="kpi-label">${ic ? icon(ic) : ''}${l}</span><strong>${value}</strong>${note ? html`<small>${note}</small>` : ''}</${new Raw(href ? 'a' : 'div')}>`;
export const card = (title, body, { sub, actions, id, cls: c = '' } = {}) => html`<section class="card ${c}" ${id ? html`id="${id}"` : ''}><header><div><h2>${title}</h2>${sub ? html`<p>${sub}</p>` : ''}</div>${actions ? html`<div class="actions">${actions}</div>` : ''}</header>${body}</section>`;
export const forecast = () => tag('info', t('forecast'), 'chart-line');
export const actual = () => tag('ok', t('actual'), 'check');
export const button = (text, attrs, { ic, kind = '' } = {}) => html`<button type="button" class="btn ${kind}" ${attrs}>${ic ? icon(ic) : ''}${text}</button>`;
export const attr = (name, value) => html`${new Raw(name)}="${value}"`;

export function toast(text, tone = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
  set(el, html`${icon(tone === 'bad' ? 'circle-exclamation' : 'circle-check')}<span>${text}</span>`);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), tone === 'bad' ? 8000 : 4000);
}
/** Runs an action from a button: no double clicks, and errors are shown instead of lost. */
export async function run(btn, fn) {
  if (btn?.disabled) return undefined;
  if (btn) { btn.disabled = true; btn.classList.add('busy'); }
  try { return await fn(); } catch (err) {
    if (!(err instanceof ApiError)) console.error(err);
    toast(err instanceof ApiError ? err.message : t('err.server'), 'bad');
    return undefined;
  } finally { if (btn) { btn.disabled = false; btn.classList.remove('busy'); } }
}

/** A native dialog. `onOpen(dialog, close)` wires it up. Resolves with the value given to close. */
export function dialog(title, body, { side = false, wide = false, onOpen } = {}) {
  const el = document.createElement('dialog');
  el.className = side ? 'side' : wide ? 'wide' : '';
  set(el, html`<header><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="${t('close')}">${icon('xmark')}</button></header><div class="dialog-body">${body}</div>`);
  document.body.append(el);
  return new Promise((resolve) => {
    let value;
    const close = (v) => { value = v; el.close(); };
    el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) close(); });
    el.addEventListener('close', () => { el.remove(); resolve(value); });
    el.showModal();
    onOpen?.(el, close);
  });
}
export const confirm = (title, text, { yes = t('confirm'), danger = false } = {}) => dialog(title, html`<div class="stack">${text instanceof Raw ? text : html`<p>${text}</p>`}<div class="actions end">${button(t('cancel'), attr('data-close', ''))}${button(yes, attr('data-yes', ''), { kind: danger ? 'danger' : 'primary' })}</div></div>`,
  { onOpen: (el, close) => $('[data-yes]', el).addEventListener('click', () => close(true)) });

export const field = (name, text, { type = 'text', value = '', hint, required, options, attrs = '', full } = {}) => html`<label class="field ${full ? 'full' : ''}"><span>${text}${required ? html` <em>*</em>` : ''}</span>${
  options ? html`<select name="${name}" ${required ? attr('required', '') : ''}>${options.map(([v, l]) => html`<option value="${v}" ${String(v) === String(value ?? '') ? attr('selected', '') : ''}>${l}</option>`)}</select>`
    : type === 'textarea' ? html`<textarea name="${name}" rows="3" ${required ? attr('required', '') : ''}>${value}</textarea>`
      : html`<input type="${type}" name="${name}" value="${value ?? ''}" ${required ? attr('required', '') : ''} ${attrs}>`}${hint ? html`<small>${hint}</small>` : ''}</label>`;
export const formData = (form) => Object.fromEntries(new FormData(form));
/** A form in a dialog. `save(values, form)` may throw; the dialog then stays open with the message. */
export const formDialog = (title, fields, save, { yes = t('save'), wide, onOpen } = {}) => dialog(title, html`<form class="stack"><div class="fields">${fields}</div><p class="form-error" role="alert" hidden></p><div class="actions end">${button(t('cancel'), attr('data-close', ''))}<button class="btn primary">${yes}</button></div></form>`, {
  wide,
  onOpen: (el, close) => {
    onOpen?.(el, close);
    const form = $('form', el);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('button.primary', form), error = $('.form-error', form);
      if (btn.disabled) return;
      btn.disabled = true; error.hidden = true;
      try { close((await save(formData(form), form)) ?? true); } catch (err) {
        if (!(err instanceof ApiError)) console.error(err);
        error.textContent = err instanceof ApiError ? err.message : t('err.server'); error.hidden = false;
      } finally { btn.disabled = false; }
    });
  },
});

// ---- table: search, sort, pages ----
/**
 * columns: { key, label, get(row) sort value, cell(row) content, num }
 * Returns { update(rows), rows() }.
 */
export function table(el, { columns, rows: all, search, sort, dir = -1, size = 25, emptyText = t('nothing'), tools = '', select, onChange }) {
  el = typeof el === 'string' ? $(el) : el;
  columns = columns.filter(Boolean);
  const state = { q: '', sort, dir, page: 0, picked: new Set() };
  let rows = all, shownRows = [];
  const value = (c, r) => (c.get ? c.get(r) : r[c.key]);
  const filter = () => {
    const q = state.q.trim().toLowerCase();
    shownRows = q && search ? rows.filter((r) => search(r).toLowerCase().includes(q)) : [...rows];
    const c = columns.find((x) => x.key === state.sort);
    if (c) shownRows.sort((a, b) => {
      const x = value(c, a), y = value(c, b);
      if (x == null || y == null) return (x == null) - (y == null);
      return state.dir * (typeof x === 'string' ? x.localeCompare(y, lang) : x - y);
    });
  };
  set(el, html`<div class="table-tools">${search ? html`<label class="search">${icon('magnifying-glass')}<input type="search" placeholder="${t('search')}" aria-label="${t('search')}"></label>` : ''}${tools}</div><div class="table-wrap"></div><div class="pager"></div>`);
  const draw = () => {
    filter();
    const pages = Math.max(1, Math.ceil(shownRows.length / size));
    state.page = Math.min(state.page, pages - 1);
    const part = shownRows.slice(state.page * size, (state.page + 1) * size);
    set($('.table-wrap', el), part.length ? html`<table><thead><tr>${select ? html`<th class="pick"><input type="checkbox" data-all aria-label="${t('select_all')}" ${shownRows.every((r) => state.picked.has(select(r))) ? attr('checked', '') : ''}></th>` : ''}${columns.map((c) => html`<th class="${c.num ? 'num' : ''}" ${state.sort === c.key ? attr('aria-sort', state.dir > 0 ? 'ascending' : 'descending') : ''}>${c.sortable === false ? c.label : html`<button type="button" data-sort="${c.key}">${c.label}${state.sort === c.key ? icon(state.dir > 0 ? 'arrow-up' : 'arrow-down') : ''}</button>`}</th>`)}</tr></thead>
      <tbody>${part.map((r) => html`<tr>${select ? html`<td class="pick"><input type="checkbox" data-pick="${select(r)}" aria-label="${t('select')}" ${state.picked.has(select(r)) ? attr('checked', '') : ''}></td>` : ''}${columns.map((c) => html`<td class="${c.num ? 'num' : ''} ${c.wide ? 'wide' : ''}">${c.cell ? c.cell(r) : value(c, r) ?? '—'}</td>`)}</tr>`)}</tbody></table>` : empty(state.q ? t('no_match') : emptyText));
    set($('.pager', el), shownRows.length > size ? html`<span>${t('rows_of', { from: state.page * size + 1, to: state.page * size + part.length, total: fmt.int(shownRows.length) })}</span><button type="button" class="btn small" data-page="-1" ${state.page ? '' : attr('disabled', '')}>${t('prev')}</button><button type="button" class="btn small" data-page="1" ${state.page < pages - 1 ? '' : attr('disabled', '')}>${t('next')}</button>` : shownRows.length ? html`<span>${t('rows', { n: fmt.int(shownRows.length) })}</span>` : '');
  };
  $('.search input', el)?.addEventListener('input', (e) => { state.q = e.target.value; state.page = 0; draw(); });
  $('.table-wrap', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    if (state.sort === b.dataset.sort) state.dir *= -1; else { state.sort = b.dataset.sort; state.dir = -1; }
    draw();
    $(`[data-sort="${state.sort}"]`, el)?.focus();
  });
  $('.table-wrap', el).addEventListener('change', (e) => {
    if (e.target.matches('[data-all]')) { state.picked = new Set(e.target.checked ? shownRows.map(select) : []); draw(); } else if (e.target.matches('[data-pick]')) state.picked[e.target.checked ? 'add' : 'delete'](Number(e.target.dataset.pick));
    else return;
    onChange?.(state.picked);
  });
  $('.pager', el).addEventListener('click', (e) => { const b = e.target.closest('[data-page]'); if (b) { state.page += Number(b.dataset.page); draw(); el.scrollIntoView({ block: 'start' }); } });
  draw();
  return { update: (r) => { rows = r; state.page = 0; state.picked = new Set(); draw(); onChange?.(state.picked); }, picked: () => state.picked };
}
export const searchItem = (m) => [m.name, m.variant, m.sku, m.category].filter(Boolean).join(' ');

/** Export menu for one kind of table. */
export const exportMenu = (kind, query = '') => (can('export') ? html`<details class="menu"><summary class="btn">${icon('download')}${t('export')}</summary><div>${['xlsx', 'csv', 'pdf'].map((f) => html`<a href="/api/export/${kind}/${f}?lang=${lang}${query}" download>${t(`file.${f}`)}</a>`)}</div></details>` : '');
/** Buttons that act as one choice: [[value, text]]. */
export const segments = (name, options, value) => html`<div class="segments" role="group">${options.map(([v, l]) => html`<button type="button" data-${new Raw(name)}="${v}" aria-pressed="${String(String(v) === String(value))}">${l}</button>`)}</div>`;

// ---- layout ----
const NAV = [
  ['dashboard', 'gauge-high', '/dashboard.html'], ['products', 'boxes-stacked', '/products.html'], ['inventory', 'warehouse', '/inventory.html'],
  ['fast', 'bolt', '/products.html?class=fast'], ['normal', 'arrow-trend-up', '/products.html?class=normal'], ['slow', 'hourglass-half', '/products.html?class=slow'], ['dead', 'skull', '/dead-stock.html'],
  ['restock', 'cart-plus', '/restock.html'], ['purchase-orders', 'file-invoice', '/purchase-orders.html'], ['suppliers', 'truck-field', '/suppliers.html'],
  ['alerts', 'bell', '/alerts.html'], ['analytics', 'chart-column', '/analytics.html'], ['finance', 'sack-dollar', '/finance.html', 'finance.view'], ['aging', 'calendar-days', '/aging.html'],
  ['advisor', 'robot', '/advisor.html'], ['reports', 'file-lines', '/reports.html'], ['salla', 'plug', '/salla.html'], ['settings', 'gear', '/settings.html'],
];
const GROUPS = { dashboard: 'overview', fast: 'movement', restock: 'purchasing', alerts: 'insight', salla: 'system' };

/** Data freshness and gaps, shown on every page that shows numbers. */
export function sourceBar(d) {
  const s = d?.source;
  if (!s) return '';
  const notes = [];
  if (!s.has_products) notes.push(['warn', t(s.connection === 'connected' ? 'src.first_sync' : 'src.not_connected'), '/salla.html']);
  if (s.connection === 'error') notes.push(['bad', t('src.error'), '/salla.html']);
  if (s.orders_waiting) notes.push(['warn', t('src.waiting', { n: fmt.int(s.orders_waiting) }), '/salla.html']);
  if (s.orders_unmapped) notes.push(['warn', t('src.unmapped', { n: s.orders_unmapped }), '/salla.html']);
  if (s.last_ok_at && Date.now() - new Date(s.last_ok_at) > 6 * 3600_000 && s.connection === 'connected') notes.push(['warn', t('src.stale'), '/salla.html']);
  return html`<div class="source">${icon('database')}<span>${s.has_products ? t('src.line', { store: s.store ?? t('src.import'), time: fmt.time(s.last_ok_at ?? d.as_of), from: s.history_start ? fmt.date(s.history_start) : '—' }) : t('src.none')}</span></div>${notes.map(([tone, text, href]) => html`<a class="notice ${tone}" href="${href}">${icon(tone === 'bad' ? 'circle-exclamation' : 'triangle-exclamation')}<span>${text}</span></a>`)}`;
}

function layout(page) {
  const here = page === 'products' && ['fast', 'normal', 'slow'].includes(params.get('class')) ? params.get('class') : page === 'dead-stock' ? 'dead' : page;
  document.title = `${t(`nav.${here}`)} · Smart Stock Manager`;
  set(document.body, html`<a class="skip" href="#view">${t('skip')}</a>
  <aside id="sidebar"><a class="brand" href="/dashboard.html"><span class="logo">${icon('cubes')}</span><span><b>Smart Stock</b><small>${session.store ?? t('brand_sub')}</small></span></a>
    <nav aria-label="${t('nav')}">${NAV.filter((n) => !n[3] || can(n[3])).map(([k, ic, href]) => html`${GROUPS[k] ? html`<p>${t(`group.${GROUPS[k]}`)}</p>` : ''}<a href="${href}" ${k === here ? attr('aria-current', 'page') : ''}>${icon(ic)}<span>${t(`nav.${k}`)}</span>${k === 'alerts' && session.open_alerts ? html`<em>${session.open_alerts}</em>` : ''}</a>`)}</nav></aside>
  <div class="shade" data-menu></div>
  <div class="page"><header class="topbar"><button type="button" class="icon-btn menu-btn" data-menu aria-label="${t('menu')}">${icon('bars')}</button><h1>${t(`nav.${here}`)}</h1>
    ${converted() ? html`<span class="tag s-info" title="${t('converted_hint')}">${icon('coins')}${t('converted', { from: session.currency, to: session.display_currency, rate: session.display_rate })}</span>` : ''}
    <a class="conn ${session.connection}" href="/salla.html"><i></i><span>${t(`conn.${session.connection}`)}</span></a>
    <button type="button" class="btn small" id="lang">${lang === 'ar' ? 'English' : 'عربي'}</button>
    <details class="menu"><summary class="btn small">${icon('user')}<span class="hide-s">${session.user.name}</span></summary><div><p>${session.user.name}<small>${t(`role.${session.user.role}`)}</small></p><button type="button" id="password">${t('change_password')}</button><button type="button" id="logout">${t('logout')}</button></div></details></header>
  <main id="view" tabindex="-1"><div class="loading">${icon('spinner fa-spin')}<span>${t('loading')}</span></div></main></div><div id="toasts" aria-live="polite"></div>`);
  $$('[data-menu]').forEach((b) => b.addEventListener('click', () => document.body.classList.toggle('open')));
  $('#lang').addEventListener('click', () => setLang(lang === 'ar' ? 'en' : 'ar'));
  $('#logout').addEventListener('click', (e) => run(e.currentTarget, async () => { await api('/logout', { method: 'POST' }); location.href = '/index.html'; }));
  $('#password').addEventListener('click', async () => {
    const ok = await formDialog(t('change_password'), [field('current', t('password_current'), { type: 'password', required: true, attrs: attr('autocomplete', 'current-password') }), field('password', t('password_new'), { type: 'password', required: true, hint: t('password_hint'), attrs: attr('autocomplete', 'new-password') })], (v) => api('/password', { method: 'POST', body: v }));
    if (ok) toast(t('saved'));
  });
  // Menus close when something else is clicked.
  document.addEventListener('click', (e) => $$('details.menu[open]').forEach((d) => { if (!d.contains(e.target) || e.target.closest('details.menu > div')) d.open = false; }));
  document.addEventListener('click', async (e) => { const b = e.target.closest('[data-item]'); if (b) (await import('./item.js')).openItem(Number(b.dataset.item)); });
  $('nav [aria-current]')?.scrollIntoView({ block: 'nearest' });
}

/** Every page calls this with a function that fills #view. Returned function reloads the page content. */
export async function start(render) {
  const page = document.body.dataset.page;
  try {
    session = await api('/session');
    if (!session.user) { location.replace(`/index.html?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
    if (!localStorage.getItem('lang') && session.language !== lang) { lang = session.language; applyLang(); }
    layout(page);
  } catch (err) { set(document.body, html`<main class="empty">${icon('plug-circle-xmark')}<p>${err.message}</p></main>`); return; }
  const load = async () => {
    try { await render($('#view'), load); } catch (err) {
      if (!(err instanceof ApiError)) console.error(err);
      set('#view', html`<div class="empty">${icon('circle-exclamation')}<p>${err instanceof ApiError ? err.message : t('err.server')}</p>${button(t('retry'), attr('id', 'retry'), { kind: 'primary' })}</div>`);
      $('#retry').addEventListener('click', load);
    }
  };
  document.addEventListener('ssm:changed', load);
  await load();
}
export const changed = () => document.dispatchEvent(new Event('ssm:changed'));
export const query = params;
export const noData = (d) => !d.source.has_products;
export const connectFirst = (d) => html`${sourceBar(d)}<div class="empty big">${icon('plug')}<h2>${t('connect.title')}</h2><p>${t('connect.text')}</p><a class="btn primary" href="/salla.html">${t('connect.go')}</a></div>`;
