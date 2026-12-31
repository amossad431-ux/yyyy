import ExcelJS from 'exceljs';
import { T, reason } from '../../public/assets/js/i18n.js';
import { aging, summary } from '../engine/finance.js';
import { getDataset, getReceipts, getRecovery } from '../engine/dataset.js';
import { planRestock } from '../engine/restock.js';
import { evaluateAlert, priorityRank } from '../engine/alerts.js';
import { notFound } from '../lib/errors.js';
import { getOrder } from './purchase-orders.js';

const col = (key, get, type = 'text', width = 14, money = false) => ({ key, get, type, width, money });
const ID = [col('item_id', (m) => m.id, 'int', 9), col('sku', (m) => m.sku, 'text', 18), col('product', (m) => [m.name, m.variant].filter(Boolean).join(' - '), 'text', 40)];
const prefixed = (path) => ID.map((c) => ({ ...c, get: (r) => c.get(r[path]) }));
const why = (lang, list) => list.map((w) => reason(lang, w)).join(' ');

/** Every table that can be exported, defined once for CSV, Excel and PDF. */
export async function buildTable(kind, { lang, finance, id, horizon = 30 }) {
  let columns, list, title = T(lang, `export.${kind}`), subtitle;
  const data = await getDataset();
  if (kind === 'products' || kind === 'snapshot') {
    list = data.items;
    columns = [...ID, col('category', (m) => m.category, 'text', 18), col('class', (m) => T(lang, `cls.${m.cls}`)), col('available', (m) => (m.unlimited ? null : m.available), 'int', 10), col('reserved', (m) => m.reserved, 'int', 10), col('incoming', (m) => m.incoming, 'int', 10),
      col('price', (m) => m.price, 'money'), col('cost', (m) => m.cost, 'money', 12, true), col('stock_value', (m) => m.stock_value, 'money', 14, true)];
    if (kind === 'products') columns.push(col('units_30', (m) => m.units_30, 'int', 10), col('units_90', (m) => m.units_90, 'int', 10), col('revenue_90', (m) => m.revenue_90, 'money', 14, true), col('profit_90', (m) => m.profit_90, 'money', 14, true), col('ads', (m) => m.ads, 'num', 10),
      col('days_left', (m) => m.days_left, 'int', 10), col('last_sale', (m) => m.last_sale, 'date', 12), col('min_stock', (m) => m.min_stock, 'int', 10), col('lead_time', (m) => m.lead_time, 'int', 10), col('why', (m) => why(lang, m.why), 'text', 60));
  } else if (kind === 'restock') {
    const plan = planRestock(data.items, horizon, data.settings, data.today, data.settings.restock.monthly_budget);
    list = plan.buy;
    subtitle = T(lang, 'export.restock_sub', { days: horizon });
    columns = [...prefixed('item'), col('class', (r) => T(lang, `cls.${r.item.cls}`)), col('available', (r) => r.item.available, 'int', 10), col('incoming', (r) => r.item.incoming, 'int', 10), col('ads', (r) => r.item.ads, 'num', 10), col('lead_time', (r) => r.item.lead_time, 'int', 10),
      col('safety_stock', (r) => r.safety_stock, 'int', 10), col('reorder_point', (r) => r.reorder_point, 'int', 10), col('quantity', (r) => r.quantity, 'int', 10), col('buy_by', (r) => r.buy_by, 'date', 12), col('supplier', (r) => r.item.supplier_name, 'text', 18),
      col('purchase_price', (r) => r.item.purchase_price, 'money', 12, true), col('order_cost', (r) => r.cost, 'money', 14, true), col('profit_at_risk', (r) => r.loss.profit, 'money', 14, true), col('why', (r) => why(lang, r.why), 'text', 60)];
  } else if (kind === 'dead-stock') {
    list = (await getRecovery(data)).sort((a, b) => (b.invested ?? 0) - (a.invested ?? 0));
    const s = (key) => (p) => p.strategies.find((x) => x.key === key);
    columns = [...prefixed('item'), col('available', (p) => p.units, 'int', 10), col('cost', (p) => p.item.cost, 'money', 12, true), col('price', (p) => p.original_price, 'money'), col('invested', (p) => p.invested, 'money', 14, true),
      col('days_since_sale', (p) => p.item.days_since_sale, 'int', 10), col('idle_days', (p) => p.item.idle_days, 'int', 10), col('units_30', (p) => p.item.units_30, 'int', 9), col('units_60', (p) => p.item.units_60, 'int', 9), col('units_90', (p) => p.item.units_90, 'int', 9),
      col('strategy', (p) => (p.recommended ? T(lang, `st.${p.recommended}`) : ''), 'text', 14), col('discount_percent', (p) => s('discount')(p)?.percent, 'int', 10), col('discount_price', (p) => s('discount')(p)?.all.price, 'money'),
      col('discount_profit', (p) => s('discount')(p)?.all.profit, 'money', 14, true), col('liquidation_price', (p) => s('liquidation')(p)?.floor, 'money', 12, true), col('liquidation_loss', (p) => s('liquidation')(p)?.loss, 'money', 12, true)];
  } else if (kind === 'aging') {
    list = aging(data.items, await getReceipts(data), data.today).flatMap((b) => b.items.map((i) => ({ ...i, bucket: b.to == null ? `${b.from - 1}+` : `${b.from}-${b.to}` })));
    columns = [...ID, col('age_bucket', (r) => r.bucket, 'text', 12), col('age', (r) => r.age, 'int', 10), col('units', (r) => r.units, 'int', 10), col('stock_value', (r) => r.cost, 'money', 14, true), col('class', (r) => T(lang, `cls.${r.cls}`))];
  } else if (kind === 'alerts') {
    list = data.items.map((m) => ({ m, a: evaluateAlert(m) })).filter((x) => x.a).sort((x, y) => priorityRank(y.a.priority) - priorityRank(x.a.priority));
    columns = [...prefixed('m'), col('priority', (x) => T(lang, `prio.${x.a.priority}`)), col('available', (x) => x.m.available, 'int', 10), col('ads', (x) => x.m.ads, 'num', 10), col('stockout_date', (x) => x.m.stockout_date, 'date', 12), col('why', (x) => why(lang, x.a.triggers), 'text', 60)];
  } else if (kind === 'finance') {
    const s = summary(data.items, await getRecovery(data), data.settings);
    list = [['k.cost_value', s.cost_value], ['k.sales_value', s.sales_value], ['k.potential_profit', s.potential_profit], ['k.trapped', s.trapped], ['k.slow_capital', s.slow_capital], ['fin.fast_capital', s.classes.fast.capital], ['fin.recoverable', s.recoverable], ['fin.incoming', s.incoming_value]].map(([k, v]) => ({ name: T(lang, k), v }));
    columns = [col('measure', (r) => r.name, 'text', 44), col('value', (r) => r.v, 'money', 18, true)];
  } else if (kind === 'purchase-order') {
    const po = await getOrder(id);
    list = po.lines;
    title = `${T(lang, 'po.title')} ${po.number}`;
    subtitle = [po.supplier_name, T(lang, `po.st.${po.status}`), po.expected_date].filter(Boolean).join(' · ');
    columns = [col('sku', (l) => l.sku, 'text', 18), col('product', (l) => [l.name, l.variant].filter(Boolean).join(' - '), 'text', 44), col('quantity', (l) => l.quantity, 'int', 10), col('received', (l) => l.received, 'int', 10), col('unit_cost', (l) => l.unit_cost, 'money', 12, true), col('line_total', (l) => l.quantity * l.unit_cost, 'money', 14, true)];
  } else throw notFound();
  columns = columns.filter((c) => finance || !c.money);
  return {
    title, subtitle, lang, currency: data.currency, as_of: data.as_of, today: data.today, store: data.source.store,
    columns: columns.map((c) => ({ ...c, header: T(lang, `col.${c.key}`) + (c.type === 'money' ? ` (${data.currency})` : '') })), rows: list.map((r) => columns.map((c) => c.get(r) ?? null)),
  };
}

/** A cell that starts like a formula would run in Excel, so it is made plain text. */
const safeCell = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function toCsv(table) {
  const cell = (v) => {
    const s = v == null ? '' : String(safeCell(v));
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\uFEFF${[table.columns.map((c) => c.header), ...table.rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

export async function toXlsx(table) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(table.title.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31), { views: [{ state: 'frozen', ySplit: 1, rightToLeft: table.lang === 'ar' }] });
  sheet.columns = table.columns.map((c) => ({ header: c.header, width: c.width, style: { numFmt: { money: '#,##0.00', num: '0.000', int: '0' }[c.type] ?? 'General' } }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F1F3D' } };
  for (const r of table.rows) sheet.addRow(r.map(safeCell));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: table.columns.length } };
  return Buffer.from(await book.xlsx.writeBuffer());
}
