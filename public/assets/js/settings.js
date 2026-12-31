import { $, $$, ApiError, api, attr, button, can, card, changed, field, fmt, formDialog, html, icon, run, set, start, t, table, tag, toast } from './app.js';

const ROLES = ['owner', 'inventory_manager', 'purchasing_manager', 'warehouse', 'accountant'];
start(async (view) => {
  const owner = can('settings'), log = can('activity.view');
  if (!owner && !log) { set(view, html`<div class="empty">${icon('lock')}<p>${t('err.forbidden')}</p></div>`); return; }
  const [s, users, activity] = await Promise.all([owner ? api('/settings') : null, owner ? api('/users') : [], log ? api('/activity') : []]);
  const input = (g, k, f) => {
    const v = s.values[g][k], name = `${g}.${k}`, l = t(`set.${name}`), hint = t(`set.${name}_h`), h = hint === `set.${name}_h` ? '' : hint;
    if (f.type === 'bool') return html`<label class="check"><input type="checkbox" name="${name}" ${v ? attr('checked', '') : ''}><span>${l}${h ? html`<small>${h}</small>` : ''}</span></label>`;
    if (f.type === 'multi') return html`<fieldset class="full"><legend>${l}</legend>${h ? html`<small>${h}</small>` : ''}<div class="chips">${f.options.map((o) => html`<label><input type="checkbox" name="${name}" value="${o}" ${v.includes(o) ? attr('checked', '') : ''}><span>${t(`os.${o}`)}</span></label>`)}</div></fieldset>`;
    if (f.type === 'pick') return field(name, l, { value: v, hint: h, options: f.options.map((o) => [o, t(`opt.${name}.${o}`)]) });
    return field(name, l, { value: v, hint: h, type: f.type === 'text' ? 'text' : 'number', attrs: f.type === 'text' ? '' : html`min="${f.min}" max="${f.max}" step="${f.type === 'int' ? 1 : 'any'}" required` });
  };
  set(view, html`${owner ? html`<nav class="chips-nav">${Object.keys(s.schema).map((g) => html`<a href="#${g}">${t(`set.${g}`)}</a>`)}<a href="#users">${t('set.users')}</a><a href="#activity">${t('set.activity')}</a></nav>
    ${Object.entries(s.schema).map(([g, fields]) => card(t(`set.${g}`), html`<form data-group="${g}" class="stack" novalidate>${g === 'notifications' ? html`<p>${['email', 'telegram', 'slack'].map((c) => html`${tag(s.channels[c] ? 'ok' : 'muted', `${t(`ch.${c}`)}: ${t(s.channels[c] ? 'ch.ready' : 'ch.off')}`)} `)}</p>` : ''}<div class="fields">${Object.entries(fields).map(([k, f]) => input(g, k, f))}</div><p class="form-error" role="alert" hidden></p><div class="actions end">${g === 'notifications' ? button(t('set.test'), attr('id', 'test'), { ic: 'paper-plane' }) : ''}<button class="btn primary">${t('save')}</button></div></form>`, { id: g, sub: t(`set.${g}_sub`) }))}
    ${card(t('set.ai'), html`<p>${tag(s.ai.ready ? 'ok' : 'muted', t(s.ai.ready ? 'adv.ai_on' : 'adv.ai_off'), 'robot')} ${s.ai.model ? html`<code dir="ltr">${s.ai.model}</code>` : ''}</p><p class="muted">${t('set.ai_text')} <code dir="ltr">ANTHROPIC_API_KEY, ANTHROPIC_MODEL</code></p>`)}
    ${card(t('set.users'), html`<div id="user-list"></div>`, { id: 'users', actions: button(t('user.new'), attr('id', 'new-user'), { ic: 'user-plus', kind: 'primary' }) })}` : ''}
    ${card(t('set.activity'), html`<div id="activity-list"></div>`, { id: 'activity', sub: t('set.activity_sub') })}`);

  table('#activity-list', { rows: activity, size: 15, search: (a) => `${t(`log.${a.action}`)} ${a.user_name}`, columns: [{ key: 'created_at', label: t('date'), cell: (a) => fmt.time(a.created_at) }, { key: 'user_name', label: t('user.name'), cell: (a) => a.user_name ?? '—' }, { key: 'action', label: t('user.action'), cell: (a) => t(`log.${a.action}`) }, { key: 'entity', label: t('user.on'), cell: (a) => html`<bdi>${[a.entity, a.entity_id].filter(Boolean).join(' #')}</bdi>` }, { key: 'details', label: t('user.details'), sortable: false, wide: true, cell: (a) => html`<small dir="auto">${Object.entries(a.details ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}</small>` }] });
  if (!owner) return;
  $$('form[data-group]').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const g = form.dataset.group, btn = $('button.primary', form), error = $('.form-error', form), data = new FormData(form), out = {};
    for (const [k, f] of Object.entries(s.schema[g])) out[k] = f.type === 'bool' ? data.has(`${g}.${k}`) : f.type === 'multi' ? data.getAll(`${g}.${k}`) : f.type === 'pick' || f.type === 'text' ? data.get(`${g}.${k}`) : data.get(`${g}.${k}`) === '' ? '' : Number(data.get(`${g}.${k}`));
    btn.disabled = true; error.hidden = true;
    try { s.values = await api('/settings', { method: 'PUT', body: { [g]: out } }); toast(t('saved')); if (g === 'general') setTimeout(() => location.reload(), 600); } catch (err) {
      error.textContent = err instanceof ApiError ? (err.code === 'invalid_setting' ? t('err.invalid_setting', { field: t(`set.${err.params.field}`) }) : err.message) : t('err.server'); error.hidden = false;
    } finally { btn.disabled = false; }
  }));
  $('#test').addEventListener('click', (e) => run(e.currentTarget, async () => { const r = await api('/settings/test-notification', { method: 'POST' }); const list = Object.entries(r); if (!list.length) toast(t('set.no_channel'), 'bad'); for (const [c, v] of list) toast(`${t(`ch.${c}`)}: ${v === 'sent' ? t('ch.sent') : v}`, v === 'sent' ? 'ok' : 'bad'); }));
  const editUser = (u) => formDialog(t(u ? 'user.edit' : 'user.new'), html`${field('name', t('name'), { value: u?.name, required: true })}${field('email', t('email'), { type: 'email', value: u?.email, required: true })}${field('role', t('user.role'), { value: u?.role ?? 'warehouse', options: ROLES.map((r) => [r, t(`role.${r}`)]), hint: t('user.role_hint') })}${field('password', t(u ? 'password_new' : 'password'), { type: 'password', required: !u, hint: t(u ? 'user.keep_password' : 'password_hint'), attrs: attr('autocomplete', 'new-password') })}${u ? html`<label class="check full"><input type="checkbox" name="active" ${u.active ? attr('checked', '') : ''}><span>${t('user.active')}</span></label>` : ''}`, (v) => api(`/users${u ? `/${u.id}` : ''}`, { method: u ? 'PUT' : 'POST', body: { ...v, active: u ? v.active === 'on' : true } }));
  table('#user-list', { rows: users, sort: 'id', dir: 1, columns: [{ key: 'name', label: t('name'), cell: (u) => html`${u.name}<small class="block"><bdi>${u.email}</bdi></small>` }, { key: 'role', label: t('user.role'), cell: (u) => html`${t(`role.${u.role}`)}<small class="block">${t(`role.${u.role}_h`)}</small>`, wide: true }, { key: 'active', label: t('status'), cell: (u) => tag(u.active ? 'ok' : 'muted', t(u.active ? 'user.on_' : 'user.off')) }, { key: 'last_login_at', label: t('user.last'), cell: (u) => fmt.time(u.last_login_at) }, { key: 'do', label: '', sortable: false, cell: (u) => button(t('edit'), attr('data-user', u.id), { kind: 'small' }) }] });
  const saved = (r) => { if (r) { toast(t('saved')); changed(); } };
  $('#new-user').addEventListener('click', async () => saved(await editUser()));
  $('#user-list').addEventListener('click', async (e) => { const b = e.target.closest('[data-user]'); if (b) saved(await editUser(users.find((u) => u.id === Number(b.dataset.user)))); });
  if (location.hash) $(location.hash)?.scrollIntoView();
});
