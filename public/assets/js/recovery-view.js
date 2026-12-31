import { $$, ApiError, api, attr, button, can, confirm, field, fmt, formDialog, html, icon, itemCell, label, lang, set, t, tag, toast } from './app.js';
import { campaigns } from './campaign-copy.js';

const row = (k, v) => html`<li><span>${k}</span><b>${v}</b></li>`;
const outcome = (s) => html`${row(t('rec.if_all', { n: fmt.int(s.all.units) }), html`<bdi>${fmt.money(s.all.revenue)}</bdi>`)}${row(t('rec.if_some', { percent: s.assumption }), html`<bdi>${fmt.money(s.assumed.revenue)}</bdi>`)}${row(t('rec.profit_all'), s.all.profit == null ? t('item.no_cost') : html`<bdi class="${s.all.profit < 0 ? 'down' : 'up'}">${fmt.money(s.all.profit)}</bdi>`)}`;

/** The five strategies for one item, with the buttons that record a decision. */
export function strategies(el, plan) {
  const s = (k) => plan.strategies.find((x) => x.key === k), f = can('finance.view');
  if (!plan.strategies.length) { set(el, html`<p class="muted">${t('rec.no_price')}</p>`); return; }
  const choose = (k) => (can('recovery.request') && f ? button(t('rec.choose'), attr('data-choose', k), { kind: plan.recommended === k ? 'primary small' : 'small' }) : '');
  const box = (k, ic, body, action = choose(k)) => html`<article class="${plan.recommended === k ? 'best' : ''}"><h5>${icon(ic)}${t(`st.${k}`)}${plan.recommended === k ? tag('ok', t('recommended'), 'star') : ''}</h5>${body}${action}</article>`;
  const d = s('discount'), b = s('bundle'), x = s('cross_sell'), l = s('liquidation'), copy = campaigns(lang, plan, label(plan.item), (v) => fmt.store(v));
  set(el, html`${plan.missing?.includes('cost') && f ? html`<p class="notice warn">${icon('triangle-exclamation')}<span>${t('rec.no_cost')}</span></p>` : ''}<div class="strategies">
    ${box('discount', 'percent', html`<ul class="lines">${row(t('rec.price'), html`<s>${fmt.money(plan.original_price)}</s> ${fmt.money(d.all.price)}`)}${row(t('rec.percent'), fmt.pct(d.percent))}${f ? outcome(d) : ''}</ul>${d.limited_by_cost ? html`<p class="muted">${t('rec.at_cost')}</p>` : ''}`)}
    ${b ? box('bundle', 'layer-group', html`<p>${t('rec.with')} <button type="button" class="link" data-item="${b.with.id}">${label(b.with)}</button>${b.with.together ? html` <small>${t('rec.together', { n: b.with.together })}</small>` : ''}</p><ul class="lines">${row(t('rec.bundle_price'), html`<s>${fmt.money(b.separate_price)}</s> ${fmt.money(b.all.price)}`)}${f ? html`${row(t('rec.bundle_cost'), fmt.money(b.total_cost))}${row(t('rec.profit_some', { n: b.assumed.units }), fmt.money(b.assumed.profit))}` : ''}${row(t('rec.reduce'), t('rec.up_to', { n: fmt.int(b.all.units), percent: b.reduction }))}</ul>`) : ''}
    ${x ? box('cross_sell', 'shuffle', html`<p class="muted">${t('rec.cross')}</p>${x.with.map((m) => html`<div>${itemCell(m)}</div>`)}`) : ''}
    ${copy.length ? box('campaign', 'bullhorn', html`<div class="copy">${copy.map((c, i) => html`<details ${i ? '' : attr('open', '')}><summary>${t(`camp.${c.type}`)}</summary><p><b>${c.title}</b></p><p>${c.text}</p>${button(t('copy'), attr('data-copy', `${c.title}\n${c.text}`), { ic: 'copy', kind: 'small' })}</details>`)}</div>`) : ''}
    ${l && f ? box('liquidation', 'fire', html`<ul class="lines">${row(t('rec.floor'), fmt.money(l.floor))}${outcome(l)}${row(t('rec.loss'), html`<bdi class="down">${fmt.money(l.loss)}</bdi>`)}${row(t('rec.remaining'), fmt.int(l.remaining))}</ul>${l.loss > 0 ? html`<p class="notice bad">${icon('triangle-exclamation')}<span>${t('rec.loss_note')}</span></p>` : ''}`) : ''}</div>`);

  $$('[data-copy]', el).forEach((btn) => btn.addEventListener('click', async () => { try { await navigator.clipboard.writeText(btn.dataset.copy); toast(t('copied')); } catch { toast(t('err.clipboard'), 'bad'); } }));
  $$('[data-choose]', el).forEach((btn) => btn.addEventListener('click', async () => {
    const key = btn.dataset.choose, st = s(key), price = key === 'campaign' ? st.price : st.all?.price;
    const ask = key !== 'cross_sell';
    const saved = await formDialog(t('rec.choose_title', { name: t(`st.${key}`) }), html`<p class="full">${label(plan.item)}</p>${ask ? field('price', t(key === 'bundle' ? 'rec.bundle_price_in' : 'rec.price_in', { currency: '' }), { type: 'number', value: price, required: true, attrs: html`min="0" step="0.01"`, hint: t('rec.store_currency') }) : ''}${field('units', t('rec.units'), { type: 'number', value: key === 'bundle' ? Math.max(1, st.all.units) : plan.units, required: true, attrs: html`min="1" max="${plan.units}" step="1"` })}<p class="full muted">${t('rec.recorded')}</p>`,
      async (v) => {
        const body = { item_id: plan.item.id, strategy: key, price: v.price ?? null, units: Number(v.units), details: key === 'bundle' ? { with: st.with.id } : { type: st.type } };
        try { return await api('/recovery', { method: 'POST', body }); } catch (err) {
          if (!(err instanceof ApiError) || err.code !== 'loss_not_confirmed') throw err;
          if (!await confirm(t('rec.loss_title'), t('rec.loss_ask', { money: fmt.money(err.params.loss) }), { yes: t('rec.loss_yes'), danger: true })) throw err;
          return api('/recovery', { method: 'POST', body: { ...body, confirm_loss: true } });
        }
      });
    if (saved) { toast(t(saved.status === 'approved' ? 'rec.approved' : 'rec.waiting')); el.dispatchEvent(new Event('recovery-saved', { bubbles: true })); }
  }));
}
