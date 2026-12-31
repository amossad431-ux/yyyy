import { parseSallaDate } from '../lib/time.js';

/** Turns Salla payloads into rows. No database and no network here, so every rule can be tested. */

const amount = (v) => {
  const n = Number(typeof v === 'object' && v ? v.amount : v);
  return v == null || v === '' || !Number.isFinite(n) ? null : n;
};
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
// Salla sends 0 for a cost that was never entered. Treating it as free stock would overstate every profit.
const costOf = (v) => { const n = amount(v); return n > 0 ? n : null; };
const int = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : Math.trunc(n); };

export function mapProduct(p, tz) {
  const values = new Map((p.options ?? []).flatMap((o) => (o.values ?? []).map((v) => [v.id, v.name])));
  const variants = (p.skus ?? []).filter((s) => s.related_option_values?.length || s.related_options?.length);
  const price = amount(p.price), cost = costOf(p.cost_price);
  const base = { price, cost, unlimited: Boolean(p.unlimited_quantity) };
  return {
    product: {
      salla_id: p.id, name: p.name, image_url: p.main_image || p.thumbnail || null, url: p.urls?.customer ?? p.url ?? null, status: p.status ?? null,
      category: p.categories?.[0]?.name ?? null, categories: (p.categories ?? []).map((c) => c.name).filter(Boolean),
      regular_price: amount(p.regular_price), salla_sold: int(p.sold_quantity),
      // For a product that is not pinned, pinned_date holds the day it was created.
      listed_at: parseSallaDate(p.created_at, tz) ?? (p.is_pinned ? null : parseSallaDate(p.pinned_date, tz)),
    },
    items: variants.length
      ? variants.map((s) => ({
        variant_id: s.id, variant_name: (s.related_option_values ?? []).map((v) => (typeof v === 'object' ? v.name : values.get(v))).filter(Boolean).join(' / ') || null,
        sku: s.sku || null, barcode: s.barcode || null, price: amount(s.sale_price) > 0 && !dateOver(s) ? amount(s.sale_price) : amount(s.price) || price, cost: costOf(s.cost_price) ?? cost,
        unlimited: Boolean(s.unlimited_quantity ?? p.unlimited_quantity), quantity: int(s.stock_quantity) ?? 0,
      }))
      : [{ ...base, variant_id: null, variant_name: null, sku: p.sku || null, barcode: p.barcode || p.gtin || null, quantity: int(p.quantity) ?? 0 }],
  };
}
const dateOver = (s) => Boolean(s.sale_end && Date.parse(s.sale_end) < Date.now());

/** What a status means for sales figures. Unknown ones are kept apart and shown, never guessed. */
export function orderState(slug, sales) {
  if (sales.sale_statuses.includes(slug)) return 'sale';
  if (sales.returned_statuses.includes(slug)) return 'returned';
  if (sales.void_statuses.includes(slug)) return 'void';
  return ['payment_pending', 'request_quote'].includes(slug) ? 'pending' : 'unmapped';
}
export const statusSlug = (o) => o.status?.slug ?? null;

export function mapOrder(o, settings, storeCurrency) {
  const a = o.amounts ?? {};
  const total = amount(a.total) ?? amount(o.total) ?? 0;
  const slug = statusSlug(o);
  const refund = amount(o.payment_actions?.refund_action?.refund_amount) ?? 0;
  const goods = Math.max(0, total - (amount(a.shipping_cost) ?? 0) - (amount(a.cash_on_delivery) ?? 0) - (amount(a.tax?.amount) ?? 0));
  const currency = o.currency ?? a.total?.currency ?? null;
  const rate = Number(o.exchange_rate?.rate);
  return {
    id: o.id, reference_id: int(o.reference_id), status_slug: slug, status_name: o.status?.customized?.name ?? o.status?.name ?? null, state: orderState(slug, settings.sales),
    currency, exchange_rate: currency && storeCurrency && currency !== storeCurrency && rate > 0 ? rate : 1, total, product_total: cents(goods), refund_amount: refund,
    created_at: parseSallaDate(o.date, settings.general.timezone),
  };
}

// The documented order line has no product id, only a SKU, a name and the chosen options.
const optionNames = (i) => (i.options ?? []).flatMap((o) => [o.value].flat()).map((v) => (v && typeof v === 'object' ? v.name : v)).filter((v) => typeof v === 'string' && v).join(' / ') || null;
export const mapOrderItem = (i) => ({
  options: optionNames(i),
  id: i.id, salla_product_id: int(i.product?.id ?? i.product_id), salla_variant_id: int(i.product_sku_id ?? i.variant_id ?? i.sku_id ?? i.product?.sku_id), sku: i.sku || i.product?.sku || null, name: i.name ?? i.product?.name ?? null,
  quantity: Math.max(0, int(i.quantity) ?? 0), weight: amount(i.amounts?.total) ?? (amount(i.amounts?.price_without_tax) ?? amount(i.price) ?? 0) * (int(i.quantity) ?? 0),
});

/** Splits what the customer paid for goods over the lines, so that the lines add up to the order exactly. */
export function lineRevenue(order, lines) {
  const goods = Math.round(Math.max(0, order.product_total - (order.state === 'returned' ? 0 : order.refund_amount)) * order.exchange_rate * 100);
  const weights = lines.map((l) => Math.max(0, l.weight));
  let sum = weights.reduce((a, b) => a + b, 0);
  const w = sum > 0 ? weights : lines.map((l) => l.quantity);
  sum = w.reduce((a, b) => a + b, 0);
  if (!sum) return lines.map(() => 0);
  const shares = w.map((x) => Math.floor((goods * x) / sum));
  let rest = goods - shares.reduce((a, b) => a + b, 0);
  for (const i of w.map((x, n) => [x, n]).sort((a, b) => b[0] - a[0]).map((x) => x[1])) if (rest > 0) { shares[i]++; rest--; }
  return shares.map((s) => s / 100);
}
