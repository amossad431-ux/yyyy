import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { boot, connect } from './setup.js';
import { sampleStore } from './fake-salla.js';

const store = sampleStore();
let app, owner, item, sync, hooks, outbox;
const find = async (name, variant = null) => (await owner.get('/items')).body.items.find((m) => m.name === name && (m.variant ?? null) === variant);
const stockOf = async (id) => (await app.db.one('SELECT available FROM items WHERE id = $1', [id])).available;
const idle = async () => { for (let i = 0; i < 200; i++) { if (!await app.db.one("SELECT 1 FROM sync_runs WHERE status = 'running'") && await app.db.one('SELECT 1 FROM sync_runs')) return; await new Promise((r) => { setTimeout(r, 50); }); } throw new Error('sync did not end'); };

before(async () => {
  app = await boot(store); owner = app.client();
  sync = await import('../backend/salla/sync.js'); hooks = await import('../backend/salla/webhooks.js'); outbox = await import('../backend/salla/outbox.js');
});
after(() => app.stop());

test('nobody gets in before setup, and setup needs the code', async () => {
  assert.equal((await owner.get('/items')).status, 401);
  assert.equal((await owner.post('/setup', { token: 'wrong', name: 'A', email: 'owner@test.example', password: 'long-enough-1' })).status, 403);
  assert.equal((await owner.post('/setup', { token: 'setup-me', name: 'Owner', email: 'owner@test.example', password: 'long-enough-1' })).status, 201);
  assert.equal((await owner.post('/setup', { token: 'setup-me', name: 'B', email: 'b@test.example', password: 'long-enough-1' })).body.error, 'setup_done');
  const { password_hash } = await app.db.one('SELECT password_hash FROM users');
  assert.ok(!password_hash.includes('long-enough'));
});

test('without a connection the app shows no numbers and no success', async () => {
  const o = (await owner.get('/overview')).body;
  assert.equal(o.source.has_products, false);
  assert.equal(o.summary.products, 0);
  assert.equal((await owner.get('/salla/status')).body.connection.status, 'disconnected');
  assert.equal((await owner.post('/salla/sync', { type: 'full' })).body.error, 'salla_not_connected');
});

test('a wrong state or code does not connect', async () => {
  await owner.post('/salla/connect');
  assert.match((await owner.get('/salla/callback?code=good-code&state=x')).headers.get('location'), /bad_state/);
  const { body: { url } } = await owner.post('/salla/connect');
  assert.match((await owner.get(`/salla/callback?code=bad&state=${new URL(url).searchParams.get('state')}`)).headers.get('location'), /failed/);
  assert.equal((await owner.get('/salla/status')).body.connection.status, 'disconnected');
});

test('connecting syncs products, variants and orders', async () => {
  assert.match(await connect(owner), /result=connected/);
  await idle();
  const s = (await owner.get('/salla/status')).body;
  assert.equal(s.runs[0].status, 'success', s.runs[0].error);
  assert.equal(s.orders_waiting, 0);
  assert.equal(s.unlinked_lines, 0);
  const { access_token_enc } = await app.db.one('SELECT access_token_enc FROM salla_connection');
  assert.ok(!String(access_token_enc).includes('token-'));
  const o = (await owner.get('/overview')).body.summary;
  assert.equal(o.products, 10);
  assert.equal(o.units, 5 + 12 + 90 + 10 + 7 + 0 + 9 + 21 + 3);
  assert.equal(o.cost_value, 5 * 40 + 12 * 40 + 90 * 30 + 10 * 120 + 9 * 20 + 21 * 50 + 3 * 28);
  assert.equal(o.trapped, 10 * 120 + 20 * 50);
  assert.equal(o.missing_cost, 1);
});

test('order lines without a product id are linked by SKU, else by name and option, never by guess', async () => {
  const { token_expires_at } = await app.db.one('SELECT token_expires_at FROM salla_connection');
  assert.ok(token_expires_at > Date.now() + 13 * 86400_000, 'the token must be kept for its two weeks');
  store.product({ id: 30, name: 'بلا رمز', sku: '', variants: [{ id: 3001, name: 'أحمر', sku: '', quantity: 4 }, { id: 3002, name: 'أزرق', sku: '', quantity: 4 }] });
  store.product({ id: 31, name: 'مكرر', sku: '', quantity: 1 }); store.product({ id: 32, name: 'مكرر', sku: '', quantity: 1 });
  const ids = [store.order({ days: 1, lines: [[30, 1, 3002]] }), store.order({ days: 1, lines: [[31, 1]] })];
  await sync.runSync('full');
  const linked = async (id) => (await app.db.one('SELECT i.variant_name, oi.item_id FROM order_items oi LEFT JOIN items i ON i.id = oi.item_id WHERE oi.order_id = $1', [id]));
  assert.equal((await linked(ids[0])).variant_name, 'أزرق');
  assert.equal((await linked(ids[1])).item_id, null);
  for (const id of [30, 31, 32]) store.products.delete(id);
  for (const id of ids) store.orders.delete(id);
  await app.db.query('DELETE FROM order_items WHERE order_id = ANY($1)', [ids]); await app.db.query('DELETE FROM orders WHERE id = ANY($1)', [ids]);
  await sync.runSync('full');
});

test('classes follow the sales, each with a reason', async () => {
  const expected = [['سريع مربح', 'fast'], ['عادي', 'normal'], ['بطيء زائد', 'slow'], ['راكد', 'dead'], ['راكد بلا تكلفة', 'dead'], ['جديد', 'new']];
  for (const [name, cls] of expected) { const m = await find(name); assert.equal(m.cls, cls, `${name}: ${m.cls} ${JSON.stringify(m.why)}`); assert.ok(m.why.length); }
  assert.equal((await find('بمقاسات', 'L')).cls, 'dead');
  assert.equal((await find('راكد')).units_30, 0, 'a cancelled order is not a sale');
  assert.equal((await find('راكد بلا تكلفة')).units_30, 0, 'a returned order is not a sale');
});

test('sales figures: shipping is left out, returns do not count', async () => {
  const a = (await owner.get('/analytics')).body;
  const fast = a.items.find((m) => m.name === 'سريع مربح');
  assert.equal(fast.revenue, fast.units * 100);
  assert.equal(fast.profit, fast.units * 60);
  assert.equal(a.items.reduce((n, m) => n + m.units, 0), a.totals.units);
});

test('the restock plan uses the reorder point and leaves out dead and slow items', async () => {
  const r = (await owner.get('/restock?days=30')).body;
  const names = r.buy.map((x) => x.item.name);
  assert.ok(names.includes('سريع مربح') && names.includes('نفد وهو مطلوب'), names.join());
  assert.ok(!names.includes('راكد') && !names.includes('بطيء زائد') && !names.includes('غير محدود'));
  const x = r.buy.find((y) => y.item.name === 'سريع مربح');
  assert.equal(x.reorder_point, Math.ceil(x.item.ads * x.item.lead_time + x.safety_stock));
  assert.equal(x.cost, x.quantity * 40);
  const small = (await owner.get('/restock?days=30&budget=200')).body;
  assert.ok(small.totals.funded_cost <= 200);
});

test('a webhook must be signed, and a repeated order is recorded once', async () => {
  item = await find('سريع مربح');
  const id = store.order({ lines: [[1, 2]], status: 'under_review', date: new Date(Date.now() + 2000) });
  assert.equal((await app.hook('order.created', { id }, { secret: 'wrong' })).status, 401);
  assert.equal((await app.hook('order.created', { id })).status, 200);
  await hooks.processEvents();
  assert.equal(await stockOf(item.id), 3);
  await app.hook('order.updated', { id }); await hooks.processEvents(); await sync.runSync('orders');
  assert.equal(await stockOf(item.id), 3);
  const sales = await app.db.rows("SELECT quantity, delta FROM stock_movements WHERE item_id = $1 AND type = 'sale'", [item.id]);
  assert.deepEqual(sales, [{ quantity: -2, delta: 0 }]);
  const m = await find('سريع مربح');
  assert.equal(m.reserved, 2); assert.equal(m.on_hand, 5);
  // Cancelled: Salla puts the stock back, and the ledger shows one return.
  store.status(id, 'canceled'); store.take(1, -2);
  await app.hook('order.cancelled', { id }); await hooks.processEvents(); await hooks.processEvents();
  assert.equal(await stockOf(item.id), 5);
  assert.equal((await app.db.rows("SELECT 1 FROM stock_movements WHERE item_id = $1 AND type = 'sale_reversal'", [item.id])).length, 1);
});

test('events of another store are ignored', async () => {
  const before_ = (await app.db.one('SELECT count(*)::int AS n FROM webhook_events')).n;
  assert.equal((await (await app.hook('order.created', { id: 1 }, { merchant: 555 })).json()).ignored, 'other_store');
  assert.equal((await app.db.one('SELECT count(*)::int AS n FROM webhook_events')).n, before_);
});

test('an adjustment reaches Salla once, also when the reply is lost', async () => {
  const r = await owner.post('/stock-requests', { item_id: item.id, delta: -1, reason: 'تالف' });
  assert.equal(r.body.status, 'approved');
  assert.equal(await stockOf(item.id), 4);
  store.loseReply = true;
  await outbox.processOutbox();
  assert.equal(store.products.get(1).quantity, 4);
  await app.db.query("UPDATE salla_outbox SET next_attempt_at = now()");
  await outbox.processOutbox();
  assert.equal(store.products.get(1).quantity, 4);
  assert.equal((await app.db.one('SELECT count(*)::int AS n FROM salla_outbox WHERE status = \'done\'')).n, 1);
});

test('a change in Salla during a push is not overwritten', async () => {
  await owner.post('/stock-requests', { item_id: item.id, delta: 1, reason: 'جرد' });
  await app.db.query("UPDATE salla_outbox SET base_quantity = 4, target_quantity = 5 WHERE status = 'pending'");
  store.products.get(1).quantity = 2;
  await outbox.processOutbox();
  assert.equal(store.products.get(1).quantity, 2);
  const s = (await owner.get('/salla/status')).body;
  assert.equal(s.outbox[0].status, 'review');
  await owner.post(`/salla/outbox/${s.outbox[0].id}/retry`); await outbox.processOutbox();
  assert.equal(store.products.get(1).quantity, 3);
  await sync.runSync('products');
  assert.equal(await stockOf(item.id), 3);
});

test('large adjustments wait, and staff cannot approve or see costs', async () => {
  await owner.post('/users', { name: 'W', email: 'w@test.example', password: 'long-enough-2', role: 'warehouse' });
  const w = app.client();
  assert.equal((await w.post('/login', { email: 'w@test.example', password: 'nope' })).status, 401);
  await w.post('/login', { email: 'w@test.example', password: 'long-enough-2' });
  const list = (await w.get('/items')).body;
  assert.ok(!('cost' in list.items[0]) && !JSON.stringify(list).includes('stock_value'));
  for (const p of ['/finance', '/settings', '/users', '/export/products/csv']) assert.equal((await w.get(p)).status, 403, p);
  assert.equal((await w.get('/dead-stock')).body.plans?.[0]?.invested, undefined);
  const dead = await find('راكد');
  const r = await w.post('/stock-requests', { item_id: dead.id, delta: 50, reason: 'x' });
  assert.equal(r.body.status, 'pending');
  assert.equal(await stockOf(dead.id), 10);
  assert.equal((await w.post(`/stock-requests/${r.body.id}/approve`)).status, 403);
  assert.equal((await owner.post(`/stock-requests/${r.body.id}/reject`)).status, 200);
  assert.equal((await owner.post(`/stock-requests/${r.body.id}/approve`)).body.error, 'already_reviewed');
  assert.equal(await stockOf(dead.id), 10);
});

test('purchase order: approval, partial and repeated receipt', async () => {
  const sup = (await owner.post('/suppliers', { name: 'مورد', lead_time_days: 10, moq: 5, active: true })).body;
  const po = (await owner.post('/purchase-orders', { supplier_id: sup.id, lines: [{ item_id: item.id, quantity: 10, unit_cost: 42 }] })).body;
  assert.equal(po.status, 'draft');
  assert.equal((await owner.post(`/purchase-orders/${po.id}/receive`, { request_id: 'receipt-0', lines: [{ id: po.lines[0].id, quantity: 1 }] })).status, 409);
  await owner.post(`/purchase-orders/${po.id}/submit`);
  assert.equal((await owner.post(`/purchase-orders/${po.id}/approve`)).status, 200);
  assert.equal((await find('سريع مربح')).incoming, 10);
  const before_ = await stockOf(item.id), body = { request_id: 'receipt-1', lines: [{ id: po.lines[0].id, quantity: 4 }], update_cost: true };
  await owner.post(`/purchase-orders/${po.id}/receive`, body); await owner.post(`/purchase-orders/${po.id}/receive`, body);
  assert.equal(await stockOf(item.id), before_ + 4);
  assert.equal((await owner.get(`/purchase-orders/${po.id}`)).body.status, 'partial');
  assert.equal((await owner.post(`/purchase-orders/${po.id}/receive`, { request_id: 'receipt-2', lines: [{ id: po.lines[0].id, quantity: 7 }] })).body.error, 'po_too_many');
  await owner.post(`/purchase-orders/${po.id}/receive`, { request_id: 'receipt-3', lines: [{ id: po.lines[0].id, quantity: 6 }] });
  assert.equal((await owner.get(`/purchase-orders/${po.id}`)).body.status, 'completed');
  assert.equal((await find('سريع مربح')).cost, 42);
  await outbox.processOutbox();
  assert.equal(store.products.get(1).quantity, before_ + 10);
  // The cost of units that were already sold stays what it was.
  assert.equal((await owner.get('/analytics')).body.items.find((m) => m.id === item.id).profit % 60, 0);
});

test('a purchasing manager stops at the limit and cannot approve an own order', async () => {
  await owner.post('/users', { name: 'P', email: 'p@test.example', password: 'long-enough-3', role: 'purchasing_manager' });
  const p = app.client(); await p.post('/login', { email: 'p@test.example', password: 'long-enough-3' });
  const sup = (await p.get('/suppliers')).body[0];
  const own = (await p.post('/purchase-orders', { supplier_id: sup.id, lines: [{ item_id: item.id, quantity: 1, unit_cost: 42 }] })).body;
  await p.post(`/purchase-orders/${own.id}/submit`);
  assert.equal((await p.post(`/purchase-orders/${own.id}/approve`)).body.error, 'po_own_approval');
  const big = (await owner.post('/purchase-orders', { supplier_id: sup.id, lines: [{ item_id: item.id, quantity: 1000, unit_cost: 42 }] })).body;
  await owner.post(`/purchase-orders/${big.id}/submit`);
  assert.equal((await p.post(`/purchase-orders/${big.id}/approve`)).body.error, 'po_over_limit');
  for (const o of [own, big]) assert.equal((await owner.post(`/purchase-orders/${o.id}/cancel`)).status, 200);
});

test('selling below cost needs the loss to be accepted by the owner', async () => {
  const dead = await find('راكد');
  const body = { item_id: dead.id, strategy: 'liquidation', price: 84, units: 10, details: {} };
  const r = await owner.post('/recovery', body);
  assert.equal(r.body.error, 'loss_not_confirmed'); assert.equal(r.body.params.loss, 360);
  await owner.post('/users', { name: 'M', email: 'm@test.example', password: 'long-enough-4', role: 'inventory_manager' });
  const m = app.client(); await m.post('/login', { email: 'm@test.example', password: 'long-enough-4' });
  const waiting = await m.post('/recovery', { ...body, confirm_loss: true });
  assert.equal(waiting.body.status, 'pending');
  assert.equal((await m.post(`/recovery/${waiting.body.id}/approve`, { confirm_loss: true })).body.error, 'loss_owner_only');
  assert.equal((await owner.post(`/recovery/${waiting.body.id}/approve`)).body.error, 'loss_not_confirmed');
  assert.equal((await owner.post(`/recovery/${waiting.body.id}/approve`, { confirm_loss: true })).status, 200);
});

test('recovery plans: discounts stop at cost and the numbers add up', async () => {
  const d = (await owner.get('/dead-stock')).body;
  const p = d.plans.find((x) => x.item.name === 'راكد'), s = p.strategies.find((x) => x.key === 'discount');
  assert.equal(p.invested, 1200);
  assert.ok(s.all.price >= 120 && s.all.price < 200);
  assert.ok(Math.abs(s.all.revenue - s.all.price * 10) < 0.01);
  assert.ok(Math.abs(s.all.profit - (s.all.revenue - 1200)) < 0.01);
  assert.equal(d.plans.find((x) => x.item.name === 'راكد بلا تكلفة').strategies[0].all.profit, null);
});

test('import checks every row before anything is saved', async () => {
  const csv = '\ufeffsku,cost,min_stock\nSKU-5,20,3\nSKU-2,abc,1\nNOPE,5,1\n';
  const p = await owner.post('/import/products?filename=a.csv', null, { raw: csv });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.valid, 1); assert.equal(p.body.invalid.length, 2);
  assert.equal((await find('راكد بلا تكلفة')).cost, null);
  const done = await owner.post(`/imports/${p.body.id}/commit`);
  assert.equal(done.body.updated, 1, JSON.stringify(done.body));
  assert.equal((await owner.post(`/imports/${p.body.id}/commit`)).body.error, 'import_done');
  assert.equal((await find('راكد بلا تكلفة')).cost, 20);
  await sync.runSync('products');
  assert.equal((await find('راكد بلا تكلفة')).cost, 20, 'the sync keeps an imported cost');
  assert.equal((await owner.post('/import/products?filename=a.xlsx', null, { raw: 'not excel' })).body.error, 'import_unreadable');
});

test('exports open, and spreadsheet formulas in names stay text', async () => {
  const po = (await owner.get('/purchase-orders')).body[0];
  for (const kind of ['products', 'snapshot', 'restock', 'dead-stock', 'aging', 'alerts', 'finance', `purchase-order`]) for (const f of ['csv', 'xlsx', 'pdf']) for (const lang of ['ar', 'en']) {
    const r = await owner.get(`/export/${kind}/${f}?lang=${lang}&id=${po.id}`);
    assert.equal(r.status, 200, `${kind}.${f}: ${JSON.stringify(r.body).slice(0, 200)}`);
    const head = r.body.subarray(0, 4).toString('latin1');
    assert.ok(f === 'csv' || head === (f === 'pdf' ? '%PDF' : 'PK\x03\x04'), `${kind}.${f}`);
  }
  store.product({ id: 11, name: '=1+1', price: 10, cost: 1, quantity: 1 });
  await sync.runSync('products');
  assert.match((await owner.get('/export/products/csv')).body.toString(), /'=1\+1/);
});

test('reports, alerts, aging, finance and charts agree with the stock', async () => {
  for (const type of ['daily', 'weekly', 'monthly']) {
    const r = await owner.post(`/reports/${type}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await owner.get(`/reports/${r.body.id}/pdf?lang=ar`)).status, 200);
  }
  await owner.post('/alerts/refresh');
  const alerts = (await owner.get('/alerts')).body.alerts;
  assert.equal(alerts.find((a) => a.name === 'نفد وهو مطلوب').priority, 'CRITICAL');
  assert.ok(!alerts.some((a) => a.name === 'راكد'));
  const sum = (await owner.get('/overview')).body.summary, aging = (await owner.get('/aging')).body.buckets;
  assert.equal(aging.reduce((n, b) => n + b.units, 0), sum.units);
  assert.ok(Math.abs(aging.reduce((n, b) => n + b.cost, 0) - sum.cost_value) < 0.01);
  const fin = (await owner.get('/finance')).body;
  assert.equal(fin.summary.trapped, sum.trapped);
  for (const u of ['day', 'week', 'month']) assert.ok((await owner.get(`/charts?unit=${u}`)).body.sales.length);
});

test('the advisor answers from the data in both languages', async () => {
  const asks = { ar: ['ماذا أشتري اليوم؟', 'ما أسرع المنتجات مبيعًا؟', 'ما أبطأ 10 منتجات؟', 'ما المنتجات التي لم تبع منذ 90 يومًا؟', 'كم المال المحبوس في الراكد؟', 'ما المنتجات التي أوقف شراءها؟', 'كم رأس المال المطلوب للشراء الشهر القادم؟', 'على أي منتجات أعمل خصمًا؟', 'ما المنتجات التي أجمعها في باقة؟', 'ما المنتجات التي أعلن عنها أكثر؟', 'ما وضع المخزون هذا الشهر؟'],
    en: ['What should I restock today?', 'Which products are selling fastest?', 'What are my 10 slowest products?', 'Which products have not sold in 90 days?', 'How much money is trapped in dead stock?', 'Which products should I stop purchasing?', "How much capital do I need for next month's restocking?", 'Which products should I discount?', 'What products should I bundle together?', 'Which products should I advertise more?', 'What is my inventory situation this month?'] };
  await owner.post('/users', { name: 'A', email: 'a@test.example', password: 'long-enough-5', role: 'accountant' });
  const accountant = app.client(); await accountant.post('/login', { email: 'a@test.example', password: 'long-enough-5' });
  for (const lang of ['ar', 'en']) for (const question of asks[lang]) {
    const r = await (lang === 'ar' ? owner : accountant).post('/advisor', { question, lang });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.engine, 'rules');
    const unknown = lang === 'ar' ? 'أستطيع الإجابة عن' : 'I can answer';
    assert.ok(!r.body.answer.includes(unknown), question);
    assert.ok(!/undefined|NaN|adv\./.test(r.body.answer), r.body.answer);
  }
});

test('an expired token is renewed once, a dead one is shown as an error', async () => {
  await app.db.query("UPDATE salla_connection SET token_expires_at = now() - interval '1 day'");
  const n = store.calls.filter((c) => c.includes('token')).length;
  assert.equal((await sync.runSync('products')).status, 'success');
  assert.equal(store.calls.filter((c) => c.includes('token')).length, n + 1);
  store.tokens = { access: 'revoked-9', refresh: 'revoked-9' };
  assert.equal((await sync.runSync('products')).status, 'failed');
  const s = (await owner.get('/salla/status')).body;
  assert.equal(s.connection.status, 'error'); assert.ok(s.connection.last_error);
});

test('the ledger cannot be changed and always matches the balance', async () => {
  await assert.rejects(app.db.query('UPDATE stock_movements SET delta = 5'));
  await assert.rejects(app.db.query('DELETE FROM stock_movements'));
  const wrong = await app.db.rows('SELECT i.id FROM items i LEFT JOIN stock_movements m ON m.item_id = i.id GROUP BY i.id HAVING i.available <> COALESCE(sum(m.delta), 0)');
  assert.deepEqual(wrong, []);
});

test('requests without the app header are refused', async () => {
  assert.equal((await owner.post('/salla/disconnect', {}, { headers: { 'x-requested-with': '' } })).status, 403);
});
