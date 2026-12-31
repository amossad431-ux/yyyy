import { $, ApiError, api, attr, button, card, fmt, html, icon, lang, set, sourceBar, start, t, tag } from './app.js';

/** Answers are plain text with "- " lists and **bold**. Everything is escaped first. */
const rich = (text) => {
  const bold = (s) => s.split(/\*\*(.+?)\*\*/g).map((x, i) => (i % 2 ? html`<b>${x}</b>` : x));
  const out = [];
  let list = [];
  const flush = () => { if (list.length) out.push(html`<ul>${list}</ul>`); list = []; };
  for (const line of text.split('\n')) {
    const m = /^\s*[-•]\s+(.*)/.exec(line);
    if (m) list.push(html`<li dir="auto">${bold(m[1])}</li>`); else { flush(); if (line.trim()) out.push(html`<p dir="auto">${bold(line)}</p>`); }
  }
  flush();
  return out;
};
const ASK = ['restock', 'fastest', 'slowest', 'unsold', 'trapped', 'stop', 'budget', 'discount', 'bundle', 'advertise', 'month'];

start(async (view) => {
  const d = await api('/advisor');
  const messages = d.messages;
  set(view, html`${sourceBar(d)}${card(t('nav.advisor'), html`<div class="chat" id="chat" aria-live="polite"></div><div class="asks">${ASK.map((k) => html`<button type="button" data-ask>${t(`ask.${k}`)}</button>`)}</div><form id="ask"><textarea name="q" rows="1" maxlength="2000" required placeholder="${t('adv.placeholder')}" aria-label="${t('adv.placeholder')}"></textarea><button class="btn primary" aria-label="${t('adv.send')}">${icon('paper-plane')}</button></form>`, { sub: html`${d.ai ? tag('ok', t('adv.ai_on'), 'robot') : tag('muted', t('adv.ai_off'), 'calculator')} ${t(d.ai ? 'adv.ai_note' : 'adv.rules_note')}`, actions: button(t('adv.clear'), attr('id', 'clear'), { kind: 'small' }), cls: 'advisor' })}`);
  const chat = $('#chat'), form = $('#ask'), box = $('textarea', form);
  const draw = (waiting) => {
    set(chat, html`${messages.length || waiting ? '' : html`<div class="empty">${icon('robot')}<p>${t('adv.hello')}</p></div>`}${messages.map((m) => html`<div class="me" dir="auto">${m.question}</div><div class="bot">${rich(m.answer)}<small>${t(m.engine === 'ai' ? 'adv.by_ai' : 'adv.by_rules')} · ${fmt.time(m.created_at)}${m.ai_failed ? ` · ${t('adv.ai_failed')}` : ''}</small></div>`)}${waiting ? html`<div class="me" dir="auto">${waiting}</div><div class="bot">${icon('spinner fa-spin')} ${t('adv.thinking')}</div>` : ''}`);
    chat.scrollTop = chat.scrollHeight;
  };
  const ask = async (question) => {
    if (!question.trim() || form.dataset.busy) return;
    form.dataset.busy = '1'; box.value = '';
    draw(question);
    try { messages.push(await api('/advisor', { method: 'POST', body: { question, lang } })); draw(); } catch (err) {
      draw(); box.value = question;
      chat.insertAdjacentHTML('beforeend', String(html`<p class="notice bad">${icon('circle-exclamation')}<span>${err instanceof ApiError ? err.message : t('err.server')}</span></p>`));
      chat.scrollTop = chat.scrollHeight;
    } finally { delete form.dataset.busy; box.focus(); }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(box.value); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(box.value); } });
  $('.asks').addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (b) ask(b.textContent); });
  $('#clear').addEventListener('click', async () => { await api('/advisor', { method: 'DELETE' }); messages.length = 0; draw(); });
  draw();
});
