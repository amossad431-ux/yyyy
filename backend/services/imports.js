import ExcelJS from 'exceljs';
import { one, rows, tx } from '../db.js';
import { invalidate } from '../engine/dataset.js';
import { audit } from '../lib/audit.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { move, queuePush } from './inventory.js';

const MAX_ROWS = 10000;
/** Accepted header names, English and Arabic. */
const HEADERS = {
  item_id: ['item_id', 'item id', 'رقم الصنف'], sku: ['sku', 'رمز المنتج'], name: ['name', 'product', 'product name', 'المنتج', 'اسم المنتج'], category: ['category', 'التصنيف'],
  price: ['price', 'السعر', 'سعر البيع'], cost: ['cost', 'unit cost', 'التكلفة', 'سعر التكلفة'], quantity: ['quantity', 'available', 'stock', 'الكمية', 'المتاح'],
  min_stock: ['min_stock', 'min stock', 'الحد الأدنى'], safety_stock: ['safety_stock', 'safety stock', 'مخزون الأمان'], lead_time_days: ['lead_time_days', 'lead time', 'lead time (days)', 'مدة التوريد', 'مدة التوريد (يوم)'], moq: ['moq', 'أقل كمية طلب'],
  supplier: ['supplier', 'المورد'], purchase_price: ['purchase_price', 'purchase price', 'سعر الشراء'],
  contact_name: ['contact', 'contact name', 'جهة الاتصال'], email: ['email', 'البريد'], phone: ['phone', 'الجوال', 'الهاتف'], payment_terms: ['payment terms', 'payment_terms', 'شروط الدفع'],
};
const KINDS = {
  products: { fields: ['item_id', 'sku', 'name', 'category', 'price', 'cost', 'quantity', 'min_stock', 'safety_stock', 'lead_time_days', 'moq', 'supplier', 'purchase_price'] },
  stock: { fields: ['item_id', 'sku', 'quantity'], required: ['quantity'] },
  suppliers: { fields: ['name', 'contact_name', 'email', 'phone', 'lead_time_days', 'moq', 'payment_terms'], required: ['name'] },
};

export function parseCsv(text) {
  const out = [[]];
  let cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  const first = s.slice(0, s.search(/[\r\n]|$/));
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { out.at(-1).push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      out.at(-1).push(cell); cell = ''; out.push([]);
    } else cell += ch;
  }
  out.at(-1).push(cell);
  return out.filter((r) => r.some((x) => x.trim() !== ''));
}

async function readFile(buffer, filename) {
  if (/\.csv$/i.test(filename)) return parseCsv(buffer.toString('utf8'));
  if (!/\.xlsx$/i.test(filename)) throw bad('import_type');
  const book = new ExcelJS.Workbook();
  try { await book.xlsx.load(buffer); } catch { throw bad('import_unreadable'); }
  const list = [];
  book.worksheets[0]?.eachRow((row) => list.push(row.values.slice(1).map((v) => (v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'object' ? String(v.result ?? v.text ?? v.richText?.map((t) => t.text).join('') ?? '') : String(v)))));
  return list;
}

const DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toNumber = (v) => Number(v.replace(/[٠-٩]/g, (d) => DIGITS.indexOf(d)).replace(/٫/g, '.').replace(/[,\s٬]/g, ''));

/** Reads and checks a file. Nothing is changed until commitImport. */
export async function previewImport(req, kind, filename, buffer) {
  const def = KINDS[kind];
  if (!def) throw notFound();
  const table = await readFile(buffer, filename);
  if (table.length < 2) throw bad('import_empty');
  if (table.length - 1 > MAX_ROWS) throw bad('import_too_many', { max: MAX_ROWS });
  const clean = (h) => h.trim().toLowerCase().replace(/\s*\([a-z]{3}\)$/, '');
  const map = table[0].map((h) => def.fields.find((f) => HEADERS[f].includes(clean(h))) ?? null);
  const missing = (def.required ?? []).filter((f) => !map.includes(f));
  if (missing.length || (kind !== 'suppliers' && !map.includes('sku') && !map.includes('item_id'))) throw bad('import_columns', { columns: missing[0] ?? 'sku' });

  const items = kind === 'suppliers' ? [] : await rows('SELECT i.id, i.sku, i.available, i.unlimited, p.salla_id, p.name, i.variant_name FROM items i JOIN products p ON p.id = i.product_id WHERE i.is_active AND p.is_active');
  const byId = new Map(items.map((i) => [i.id, i]));
  const bySku = Map.groupBy(items.filter((i) => i.sku), (i) => i.sku.trim().toLowerCase());
  const seen = new Set();
  const list = table.slice(1).map((cells, n) => {
    const row = {}, errors = [];
    map.forEach((f, i) => { const v = (cells[i] ?? '').trim().replace(/^'(?=[=+\-@])/, ''); if (f && v !== '') row[f] = v; });
    for (const f of ['price', 'cost', 'purchase_price', 'quantity', 'min_stock', 'safety_stock', 'lead_time_days', 'moq', 'item_id']) {
      if (row[f] == null) continue;
      const v = toNumber(row[f]);
      const whole = !['price', 'cost', 'purchase_price'].includes(f);
      if (!Number.isFinite(v) || v < 0 || v > 1e9 || (whole && !Number.isInteger(v))) errors.push({ k: 'im_number', p: { column: f } }); else row[f] = v;
    }
    if (kind === 'suppliers') {
      if (!row.name) errors.push({ k: 'im_required', p: { column: 'name' } });
      if (row.email && !/^\S+@\S+\.\S+$/.test(row.email)) errors.push({ k: 'im_email', p: {} });
      return { line: n + 2, row, errors, action: 'upsert' };
    }
    const matches = row.item_id != null ? [byId.get(row.item_id)].filter(Boolean) : row.sku ? bySku.get(row.sku.toLowerCase()) ?? [] : [];
    let action = 'update', current = null;
    if (matches.length > 1) errors.push({ k: 'im_ambiguous', p: { sku: row.sku } });
    else if (matches.length === 1) {
      current = matches[0];
      row.item_id = current.id;
      if (seen.has(current.id)) errors.push({ k: 'im_duplicate', p: {} });
      seen.add(current.id);
      if (kind === 'products') delete row.quantity; // stock counts have their own import, with approval
      if (kind === 'products' && current.salla_id) { delete row.name; delete row.category; delete row.price; } // Salla owns these
      if (kind === 'stock' && current.unlimited) errors.push({ k: 'im_unlimited', p: {} });
    } else if (kind === 'products' && row.item_id == null && row.sku && row.name) {
      action = 'create';
      if (seen.has(row.sku.toLowerCase())) errors.push({ k: 'im_duplicate', p: {} });
      seen.add(row.sku.toLowerCase());
    } else errors.push({ k: 'im_not_found', p: {} });
    if (kind === 'stock' && row.quantity == null) errors.push({ k: 'im_required', p: { column: 'quantity' } });
    return { line: n + 2, row, errors, action, label: current ? [current.name, current.variant_name].filter(Boolean).join(' - ') : row.name, before: current?.available ?? null };
  });
  const batch = await one('INSERT INTO import_batches (kind, filename, rows, user_id) VALUES ($1,$2,$3,$4) RETURNING id', [kind, filename.slice(0, 200), JSON.stringify(list), req.user.id]);
  const good = list.filter((r) => !r.errors.length);
  return { id: batch.id, kind, total: list.length, valid: good.length, create: good.filter((r) => r.action === 'create').length, invalid: list.filter((r) => r.errors.length).slice(0, 200), sample: good.slice(0, 50) };
}

export async function commitImport(req, id) {
  const result = await tx(async (c) => {
    const batch = (await c.query('SELECT * FROM import_batches WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.user.id])).rows[0];
    if (!batch) throw notFound();
    if (batch.status !== 'preview') throw conflict('import_done');
    const good = batch.rows.filter((r) => !r.errors.length);
    const { inventory } = await getSettings();
    const out = { created: 0, updated: 0, requests: 0 };
    const supplierId = async (name) => {
      const old = (await c.query('SELECT id FROM suppliers WHERE lower(name) = lower($1) LIMIT 1', [name])).rows[0];
      return old?.id ?? (await c.query('INSERT INTO suppliers (name) VALUES ($1) RETURNING id', [name])).rows[0].id;
    };
    for (const { row, action, line } of good) {
      if (batch.kind === 'suppliers') {
        const sid = await supplierId(row.name);
        await c.query(`UPDATE suppliers SET contact_name = COALESCE($2, contact_name), email = COALESCE($3, email), phone = COALESCE($4, phone), lead_time_days = COALESCE($5, lead_time_days),
          moq = COALESCE($6, moq), payment_terms = COALESCE($7, payment_terms), updated_at = now() WHERE id = $1`, [sid, row.contact_name ?? null, row.email ?? null, row.phone ?? null, row.lead_time_days ?? null, row.moq ?? null, row.payment_terms ?? null]);
        out.updated++;
        continue;
      }
      let itemId = row.item_id;
      if (batch.kind === 'stock') {
        const item = (await c.query('SELECT available FROM items WHERE id = $1 FOR UPDATE', [itemId])).rows[0];
        const delta = row.quantity - item.available;
        if (!delta) continue;
        const direct = req.can('inventory.approve') && Math.abs(delta) <= inventory.adjustment_approval_units;
        if (direct) {
          await move(c, { itemId, type: 'adjustment', quantity: delta, key: `import:${id}:${line}`, refType: 'import', refId: id, reason: batch.filename, source: 'import', userId: req.user.id });
          await queuePush(c, itemId, delta);
          out.updated++;
        } else {
          await c.query('INSERT INTO stock_requests (item_id, delta, reason, requested_by) VALUES ($1,$2,$3,$4)', [itemId, delta, `import: ${batch.filename}`, req.user.id]);
          out.requests++;
        }
        continue;
      }
      if (action === 'create') {
        const pid = (await c.query("INSERT INTO products (name, category, categories, source) VALUES ($1, $2::text, CASE WHEN $2::text IS NULL THEN '{}'::text[] ELSE ARRAY[$2::text] END, 'import') RETURNING id", [row.name, row.category ?? null])).rows[0].id;
        itemId = (await c.query('INSERT INTO items (product_id, sku) VALUES ($1,$2) RETURNING id', [pid, row.sku])).rows[0].id;
        await move(c, { itemId, type: 'opening', quantity: row.quantity ?? 0, key: `opening:${itemId}`, source: 'import', refType: 'import', refId: id, userId: req.user.id });
        out.created++;
      } else out.updated++;
      await c.query(`UPDATE items SET price = COALESCE($2, price), cost = COALESCE($3, cost), cost_source = CASE WHEN $3::numeric IS NULL THEN cost_source ELSE 'import' END,
        min_stock = COALESCE($4, min_stock), safety_stock = COALESCE($5, safety_stock), lead_time_days = COALESCE($6, lead_time_days), moq = COALESCE($7, moq), updated_at = now() WHERE id = $1`,
      [itemId, row.price ?? null, row.cost ?? null, row.min_stock ?? null, row.safety_stock ?? null, row.lead_time_days ?? null, row.moq ?? null]);
      if (row.supplier) {
        const sid = await supplierId(row.supplier);
        await c.query('UPDATE supplier_items SET preferred = false WHERE item_id = $1 AND supplier_id <> $2', [itemId, sid]);
        await c.query(`INSERT INTO supplier_items (supplier_id, item_id, purchase_price, preferred) VALUES ($1,$2,$3,true)
          ON CONFLICT (supplier_id, item_id) DO UPDATE SET purchase_price = COALESCE($3, supplier_items.purchase_price), preferred = true`, [sid, itemId, row.purchase_price ?? null]);
      }
    }
    await c.query("UPDATE import_batches SET status = 'done' WHERE id = $1", [id]);
    await audit(req, 'import.commit', 'import', id, { kind: batch.kind, file: batch.filename, ...out }, c);
    return out;
  });
  invalidate();
  return result;
}
