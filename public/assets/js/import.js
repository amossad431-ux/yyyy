import { $, ApiError, api, attr, button, can, changed, dialog, fmt, html, icon, reason, run, set, t, toast } from './app.js';

export const importButton = (kind) => (can('import') ? button(t('import'), attr('data-import', kind), { ic: 'upload' }) : '');
export const wireImport = (root) => root.querySelectorAll('[data-import]').forEach((b) => b.addEventListener('click', () => open(b.dataset.import)));

async function open(kind) {
  const done = await dialog(t(`imp.${kind}`), html`<div class="stack"><p>${t(`imp.${kind}_text`)}</p><p class="muted">${t('imp.columns')} <code>${{ products: 'sku, name, price, cost, min_stock, lead_time_days, moq, supplier, purchase_price', stock: 'sku, quantity', suppliers: 'name, contact, email, phone, lead_time_days, moq, payment terms' }[kind]}</code></p>
    <label class="drop">${icon('file-arrow-up')}<span>${t('imp.choose')}</span><input type="file" accept=".csv,.xlsx"></label><div id="preview"></div></div>`, {
    wide: true,
    onOpen: (el, close) => {
      $('input[type=file]', el).addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const out = $('#preview', el);
        set(out, html`<div class="loading">${icon('spinner fa-spin')}</div>`);
        let p;
        try { p = await api(`/import/${kind}?filename=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file }); } catch (err) { set(out, html`<p class="notice bad">${icon('circle-exclamation')}<span>${err instanceof ApiError ? err.message : t('err.server')}</span></p>`); return; } finally { e.target.value = ''; }
        set(out, html`<div class="stack"><p><b>${file.name}</b> · ${t('imp.summary', { total: fmt.int(p.total), valid: fmt.int(p.valid), bad: fmt.int(p.total - p.valid) })}${p.create ? ` · ${t('imp.create', { n: p.create })}` : ''}</p>
          ${p.invalid.length ? html`<details ${p.valid ? '' : attr('open', '')}><summary>${t('imp.errors', { n: fmt.int(p.total - p.valid) })}</summary><ul class="lines">${p.invalid.map((r) => html`<li><span>${t('imp.line', { n: r.line })} ${r.row.sku ?? r.row.name ?? ''}</span><span class="down">${r.errors.map((x) => reason(x)).join(' ')}</span></li>`)}</ul></details>` : ''}
          ${p.sample.length ? html`<div class="table-wrap short"><table><thead><tr><th>#</th><th>${t(kind === 'suppliers' ? 'col.supplier' : 'col.product')}</th><th>${t('imp.changes')}</th></tr></thead><tbody>${p.sample.map((r) => html`<tr><td>${r.line}</td><td>${r.label ?? r.row.name}</td><td>${kind === 'stock' ? html`<bdi>${fmt.int(r.before)} → ${fmt.int(r.row.quantity)}</bdi>` : Object.entries(r.row).filter(([k]) => !['item_id', 'sku', 'name'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(' · ')}</td></tr>`)}</tbody></table></div>` : ''}
          <div class="actions end">${button(t('cancel'), attr('data-close', ''))}${p.valid ? button(t('imp.go', { n: fmt.int(p.valid) }), attr('data-go', ''), { kind: 'primary' }) : ''}</div></div>`);
        $('[data-go]', out)?.addEventListener('click', (ev) => run(ev.currentTarget, async () => close(await api(`/imports/${p.id}/commit`, { method: 'POST' }))));
      });
    },
  });
  if (done) { toast(t('imp.done', { updated: done.updated, created: done.created, requests: done.requests })); changed(); }
}
