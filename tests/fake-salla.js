import { createServer } from 'node:http';

/** A stand-in for Salla's API, used only by the tests. The app never contains sample data. */
const DAY = 86400_000;
const stamp = (d) => ({ date: new Date(d.getTime() + 3 * 3600_000).toISOString().replace('T', ' ').replace('Z', '000'), timezone_type: 3, timezone: 'Asia/Riyadh' });
const money = (amount) => ({ amount, currency: 'SAR' });

export function fakeStore() {
  const products = new Map(), orders = new Map();
  let orderId = 9000, lineId = 50000;
  const s = {
    products, orders, calls: [], failNext: null, tokens: { access: 'token-1', refresh: 'refresh-1' }, storeId: 1000,
    /** `after` runs once a write arrived, before the reply: it can break the connection to lose the reply. */
    loseReply: false,
    product(p) {
      const full = { id: p.id, name: p.name, sku: p.sku ?? `SKU-${p.id}`, status: 'sale', price: money(p.price ?? 100), regular_price: money(p.price ?? 100), cost_price: p.cost == null ? null : String(p.cost), quantity: p.quantity ?? 0, unlimited_quantity: Boolean(p.unlimited), sold_quantity: 0,
        is_pinned: false, pinned_date: stamp(new Date(Date.now() - (p.age ?? 400) * DAY)), categories: [{ id: 1, name: p.category ?? 'عام' }], urls: { customer: 'https://store.example/p' }, options: p.variants ? [{ id: 1, name: 'المقاس', values: p.variants.map((v) => ({ id: v.id * 10, name: v.name })) }] : [],
        skus: (p.variants ?? []).map((v) => ({ id: v.id, sku: v.sku ?? `V-${v.id}`, price: money(p.price ?? 100), sale_price: money(0), cost_price: v.cost ?? 0, stock_quantity: v.quantity, unlimited_quantity: false, related_option_values: [v.id * 10] })) };
      products.set(p.id, full);
      return full;
    },
    /** lines: [productId, quantity, variantId]. Salla takes the stock itself, like the real store. */
    order({ days = 0, status = 'completed', lines, take = days === 0, shipping = 0, discount = 0, refund = 0, date }) {
      const id = ++orderId;
      const items = lines.map(([pid, quantity, vid]) => {
        const p = products.get(pid);
        if (take) s.take(pid, quantity, vid);
        return { id: ++lineId, name: p.name, sku: vid ? p.skus.find((v) => v.id === vid).sku : p.sku, quantity, options: vid ? [{ id: 1, name: 'المقاس', value: { id: vid * 10, name: p.options[0].values.find((v) => v.id === vid * 10).name } }] : [], amounts: { price_without_tax: money(p.price.amount), total: money(p.price.amount * quantity) } };
      });
      const sub = items.reduce((n, i) => n + i.amounts.total.amount, 0);
      orders.set(id, { id, reference_id: 700000 + id, date: stamp(date ?? new Date(Date.now() - days * DAY)), status: { id: 1, name: status, slug: status }, currency: 'SAR', exchange_rate: { base_currency: 'SAR', exchange_currency: 'SAR', rate: '1.00000000' },
        amounts: { sub_total: money(sub), shipping_cost: money(shipping), cash_on_delivery: money(0), tax: { percent: '0.00', amount: money(0) }, total: money(sub - discount + shipping) }, payment_actions: { refund_action: { refund_amount: money(refund) } }, items });
      return id;
    },
    take(pid, n, vid) { const p = products.get(pid); if (vid) p.skus.find((v) => v.id === vid).stock_quantity -= n; else p.quantity -= n; },
    status(id, slug) { orders.get(id).status = { id: 1, name: slug, slug }; },
  };

  const page = (list, q) => {
    const per = Math.min(Number(q.get('per_page') ?? 15), 65), n = Number(q.get('page') ?? 1), part = list.slice((n - 1) * per, n * per);
    return { status: 200, success: true, data: part, pagination: { count: part.length, total: list.length, perPage: per, currentPage: n, totalPages: Math.max(1, Math.ceil(list.length / per)), links: {} } };
  };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const url = new URL(req.url, 'http://x'), path = url.pathname, q = url.searchParams;
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    s.calls.push(`${req.method} ${path}`);
    if (path === '/oauth2/token') {
      const p = new URLSearchParams(raw);
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') !== s.tokens.refresh) return send(400, { error: 'invalid_grant' });
      if (p.get('grant_type') === 'authorization_code' && p.get('code') !== 'good-code') return send(400, { error: 'invalid_grant' });
      const n = Number(s.tokens.access.split('-')[1]) + 1;
      s.tokens = { access: `token-${n}`, refresh: `refresh-${n}` };
      return send(200, { access_token: s.tokens.access, refresh_token: s.tokens.refresh, expires: 1209599, token_type: 'bearer', scope: 'offline_access' });
    }
    if (req.headers.authorization !== `Bearer ${s.tokens.access}`) return send(401, { status: 401, success: false, error: { code: 'Unauthorized', message: 'The access token is invalid' } });
    if (s.failNext) { const code = s.failNext; s.failNext = null; return send(code, { status: code, success: false, error: { code: 'error', message: 'broken' } }); }
    if (path === '/oauth2/user/info') return send(200, { data: { id: 1, name: 'User', merchant: { id: s.storeId, name: 'متجر الاختبار', domain: 'https://store.example' } } });
    if (path === '/store/info') return send(200, { data: { id: s.storeId, name: 'متجر الاختبار', domain: 'https://store.example', currency: 'SAR' } });
    if (path === '/products') return send(200, page([...products.values()], q));
    let m;
    if ((m = /^\/products\/variants\/(\d+)$/.exec(path)) && req.method === 'PUT') {
      for (const p of products.values()) for (const v of p.skus) if (v.id === Number(m[1])) v.stock_quantity = JSON.parse(raw).stock_quantity;
      if (s.loseReply) { s.loseReply = false; return req.socket.destroy(); }
      return send(200, { data: {} });
    }
    if ((m = /^\/products\/(\d+)$/.exec(path))) {
      const p = products.get(Number(m[1]));
      if (!p) return send(404, { error: { message: 'not found' } });
      if (req.method === 'PUT') { p.quantity = JSON.parse(raw).quantity; if (s.loseReply) { s.loseReply = false; return req.socket.destroy(); } }
      return send(200, { data: p });
    }
    if (path === '/orders') return send(200, page([...orders.values()].map(({ items, amounts, ...o }) => ({ ...o, total: amounts.total })), q));
    if (path === '/orders/items') return send(200, { status: 200, success: true, data: orders.get(Number(q.get('order_id')))?.items ?? [] });
    if ((m = /^\/orders\/(\d+)$/.exec(path))) { const o = orders.get(Number(m[1])); if (!o) return send(404, { error: { message: 'not found' } }); const { items, ...rest } = o; return send(200, { data: rest }); }
    send(404, { error: { message: `no route ${path}` } });
  });
  s.listen = () => new Promise((r) => { server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)); });
  s.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return s;
}

/** A store where the right class of every product is known beforehand. */
export function sampleStore() {
  const s = fakeStore();
  s.product({ id: 1, name: 'سريع مربح', price: 100, cost: 40, quantity: 5 });
  s.product({ id: 2, name: 'عادي', price: 80, cost: 40, quantity: 12 });
  s.product({ id: 3, name: 'بطيء زائد', price: 60, cost: 30, quantity: 90 });
  s.product({ id: 4, name: 'راكد', price: 200, cost: 120, quantity: 10 });
  s.product({ id: 5, name: 'راكد بلا تكلفة', price: 50, cost: null, quantity: 7 });
  s.product({ id: 6, name: 'نفد وهو مطلوب', price: 90, cost: 30, quantity: 0 });
  s.product({ id: 7, name: 'جديد', price: 70, cost: 20, quantity: 9, age: 5 });
  s.product({ id: 8, name: 'بمقاسات', price: 120, cost: 50, variants: [{ id: 801, name: 'S', quantity: 1, cost: 50 }, { id: 802, name: 'L', quantity: 20, cost: 50 }] });
  s.product({ id: 9, name: 'غير محدود', price: 10, cost: 1, unlimited: true });
  s.product({ id: 10, name: '<img src=x onerror=alert(1)>', price: 30, cost: 28, quantity: 3 });
  for (let d = 1; d <= 88; d += 3) s.order({ days: d, lines: [[1, 1], ...(d % 2 ? [[10, 1]] : [])], shipping: 20 });
  for (let d = 4; d <= 88; d += 14) s.order({ days: d, lines: [[2, 1]] });
  for (let d = 12; d <= 88; d += 35) s.order({ days: d, lines: [[3, 1]] });
  for (let d = 15; d <= 85; d += 4) s.order({ days: d, lines: [[6, 1]] });
  for (let d = 2; d <= 80; d += 5) s.order({ days: d, lines: [[8, 1, 801]] });
  s.order({ days: 150, lines: [[4, 1]] });
  s.order({ days: 5, lines: [[4, 1]], status: 'canceled' });
  s.order({ days: 6, lines: [[5, 1]], status: 'restored' });
  return s;
}
