import { $, ApiError, api, field, formData, html, icon, lang, set, setLang, t } from './app.js';

const next = new URLSearchParams(location.search).get('next');
// Only a path on this site: "//host" would leave it.
const target = next && /^\/[a-z]/.test(next) ? next : '/dashboard.html';

async function show() {
  let s;
  try { s = await api('/session'); } catch (err) { set('#login', html`<div class="empty">${icon('plug-circle-xmark')}<p>${err.message}</p></div>`); return; }
  if (s.user) { location.replace(target); return; }
  if (!localStorage.getItem('lang') && s.language !== lang) { setLang(s.language); return; }
  document.title = `${t(s.needs_setup ? 'setup.title' : 'login.title')} · Smart Stock Manager`;
  set('#login', html`<section class="login-side"><span class="logo">${icon('cubes')}</span><h1>Smart Stock Manager</h1><p>${t('login.lead')}</p><ul>${['a', 'b', 'c'].map((k) => html`<li>${icon('circle-check')}${t(`login.${k}`)}</li>`)}</ul></section>
    <section class="login-form"><button type="button" class="btn small" id="lang">${lang === 'ar' ? 'English' : 'عربي'}</button><form class="stack"><h2>${t(s.needs_setup ? 'setup.title' : 'login.title')}</h2><p class="muted">${t(s.needs_setup ? 'setup.text' : 'login.text')}</p>
      ${s.needs_setup ? html`${field('token', t('setup.token'), { required: true, hint: t('setup.token_hint') })}${field('name', t('name'), { required: true })}` : ''}
      ${field('email', t('email'), { type: 'email', required: true, attrs: html`autocomplete="username"` })}${field('password', t('password'), { type: 'password', required: true, hint: s.needs_setup ? t('password_hint') : '', attrs: s.needs_setup ? html`autocomplete="new-password" minlength="10"` : html`autocomplete="current-password"` })}
      <p class="form-error" role="alert" hidden></p><button class="btn primary block">${t(s.needs_setup ? 'setup.go' : 'login.go')}</button></form></section>`);
  $('#lang').addEventListener('click', () => setLang(lang === 'ar' ? 'en' : 'ar'));
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.btn.primary'), error = $('.form-error');
    btn.disabled = true; error.hidden = true;
    try { await api(s.needs_setup ? '/setup' : '/login', { method: 'POST', body: formData(e.target) }); location.replace(s.needs_setup ? '/salla.html' : target); } catch (err) {
      error.textContent = err instanceof ApiError ? err.message : t('err.server'); error.hidden = false; btn.disabled = false;
    }
  });
}
show();
