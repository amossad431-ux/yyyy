import { $, $$, ApiError, api, attr, button, dialog, field, fmt, formData, html, icon, session, set, t, toast } from './app.js';

/** Lines the user can edit: quantity, unit cost, remove, add. Prices are in the store currency. */
export async function orderDialog(po, items, suppliers) {
  let lines = (po?.lines ?? []).map((l) => ({ ...l, name: [l.name, l.variant].filter(Boolean).join(' - ') }));
  return dialog(po?.id ? t('po.edit', { number: po.number }) : t('po.new'), html`<form class="stack"><div class="fields">${field('supplier_id', t('col.supplier'), { required: true, value: po?.supplier_id ?? '', options: [['', t('choose')], ...suppliers.filter((s) => s.active).map((s) => [s.id, s.name])] })}${field('expected_date', t('po.expected'), { type: 'date', value: po?.expected_date ?? '' })}${field('notes', t('notes'), { type: 'textarea', value: po?.notes ?? '', full: true })}</div>
      <div id="lines"></div><label class="field full"><span>${t('po.add')}</span><input list="po-items" id="add" placeholder="${t('search')}" autocomplete="off"><datalist id="po-items">${items.map((m) => html`<option value="${[m.name, m.variant].filter(Boolean).join(' - ')}${m.sku ? ` [${m.sku}]` : ''} #${m.id}">`)}</datalist></label>
      <p class="form-error" role="alert" hidden></p><div class="actions end">${button(t('cancel'), attr('data-close', ''))}<button class="btn primary">${t('save')}</button></div></form>`, {
    wide: true,
    onOpen: (el, close) => {
      const total = () => { $('#po-total', el).textContent = fmt.store(lines.reduce((n, l) => n + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0)); };
      const draw = () => {
        set($('#lines', el), lines.length ? html`<div class="table-wrap"><table><thead><tr><th>${t('col.product')}</th><th>${t('col.quantity')}</th><th>${t('col.unit_cost')} (${session.currency})</th><th></th></tr></thead><tbody>${lines.map((l, i) => html`<tr><td class="wide">${l.name}<small class="block">${l.sku ?? ''}</small></td><td><input type="number" min="1" step="1" required value="${l.quantity}" data-line="${i}" data-k="quantity" aria-label="${t('col.quantity')}"></td><td><input type="number" min="0" step="0.01" required value="${l.unit_cost ?? ''}" data-line="${i}" data-k="unit_cost" aria-label="${t('col.unit_cost')}"></td><td><button type="button" class="icon-btn" data-remove="${i}" aria-label="${t('remove')}">${icon('trash')}</button></td></tr>`)}</tbody><tfoot><tr><td>${t('total')}</td><td></td><td id="po-total"></td><td></td></tr></tfoot></table></div>` : html`<p class="muted">${t('po.no_lines')}</p>`);
        if (lines.length) total();
      };
      $('#lines', el).addEventListener('input', (e) => { const i = e.target.dataset.line; if (i != null) { lines[i][e.target.dataset.k] = e.target.value; total(); } });
      $('#lines', el).addEventListener('click', (e) => { const b = e.target.closest('[data-remove]'); if (b) { lines = lines.filter((_, i) => i !== Number(b.dataset.remove)); draw(); } });
      $('#add', el).addEventListener('input', (e) => {
        const m = items.find((x) => x.id === Number(/#(\d+)$/.exec(e.target.value)?.[1]));
        if (!m) return;
        if (!lines.some((l) => l.item_id === m.id)) lines.push({ item_id: m.id, name: [m.name, m.variant].filter(Boolean).join(' - '), sku: m.sku, quantity: m.moq ?? 1, unit_cost: m.purchase_price ?? '' });
        e.target.value = '';
        draw();
      });
      $('form', el).addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('.btn.primary', el), error = $('.form-error', el);
        btn.disabled = true; error.hidden = true;
        try { close(await api(`/purchase-orders${po?.id ? `/${po.id}` : ''}`, { method: po?.id ? 'PUT' : 'POST', body: { ...formData(e.target), lines } })); } catch (err) { error.textContent = err instanceof ApiError ? err.message : t('err.server'); error.hidden = false; btn.disabled = false; }
      });
      draw();
    },
  });
}

/** Turns planner rows into one draft per supplier. Rows without a supplier or a price are completed here first. */
export async function draftOrders(lines) {
  const suppliers = (await api('/suppliers')).filter((s) => s.active);
  if (!lines.length) { toast(t('po.no_lines'), 'bad'); return false; }
  if (!suppliers.length) { toast(t('po.no_suppliers'), 'bad'); return false; }
  const known = new Set(suppliers.map((s) => s.id));
  const unassigned = lines.filter((l) => !known.has(l.supplier_id));
  const ok = await dialog(t('rs.create_po'), html`<form class="stack"><p>${t('po.split')}</p>${unassigned.length ? field('supplier', t('po.unassigned', { n: unassigned.length }), { required: true, value: '', options: [['', t('choose')], ...suppliers.map((s) => [s.id, s.name])] }) : ''}
      <div class="table-wrap short"><table><thead><tr><th>${t('col.product')}</th><th>${t('col.supplier')}</th><th>${t('col.quantity')}</th><th>${t('col.unit_cost')} (${session.currency})</th></tr></thead><tbody>${lines.map((l, i) => html`<tr><td class="wide">${l.name}</td><td>${suppliers.find((s) => s.id === l.supplier_id)?.name ?? '—'}</td><td>${l.quantity}</td><td><input type="number" min="0" step="0.01" required value="${l.unit_cost ?? ''}" data-cost="${i}" aria-label="${t('col.unit_cost')}"></td></tr>`)}</tbody></table></div>
      <p class="form-error" role="alert" hidden></p><div class="actions end">${button(t('cancel'), attr('data-close', ''))}<button class="btn primary">${t('po.create_drafts')}</button></div></form>`, {
    wide: true,
    onOpen: (el, close) => $('form', el).addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('.btn.primary', el), error = $('.form-error', el);
      btn.disabled = true; error.hidden = true;
      $$('[data-cost]', el).forEach((x) => { lines[x.dataset.cost].unit_cost = x.value; });
      const by = Map.groupBy(lines.filter((l) => !l.done), (l) => (known.has(l.supplier_id) ? l.supplier_id : Number(formData(e.target).supplier)));
      try {
        // A line is marked once its order exists, so trying again after an error does not order it twice.
        for (const [supplier, list] of by) { await api('/purchase-orders', { method: 'POST', body: { supplier_id: supplier, lines: list } }); list.forEach((l) => { l.done = true; }); }
        close(true);
      } catch (err) { error.textContent = err instanceof ApiError ? err.message : t('err.server'); error.hidden = false; btn.disabled = false; }
    }),
  });
  return ok;
}
