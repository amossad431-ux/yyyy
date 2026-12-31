import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

const stub = 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } export class WorkerEntrypoint extends DurableObject {}';
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (s, c, next) => s === 'cloudflare:workers'
  ? { url: 'data:text/javascript,${encodeURIComponent(stub)}', shortCircuit: true } : next(s, c);`)}`);
globalThis.scheduler = { wait: (ms) => new Promise((r) => { setTimeout(r, ms).unref(); }) };
const { App, BackupStore, default: worker } = await import('../cloudflare/worker.js');

function setup(env = {}) {
  const log = [], data = new Map();
  let stopped, failNext = false;
  const container = {
    running: false, images: { app: 'image-1' },
    start(o) { this.running = true; this.options = o; this.done = new Promise((r) => { stopped = r; }); log.push('start'); },
    monitor() { return this.done; },
    signal(n) { log.push(`signal ${n}`); this.running = false; stopped(); },
    async destroy() { log.push('destroy'); },
    async inspect() { return { labels: this.options.labels }; },
    async interceptOutboundHttp(host) { log.push(`intercept ${host}`); },
    async setInactivityTimeout() {},
    getTcpPort: () => ({ fetch: async (r) => {
      const req = new Request(r);
      if (failNext && !req.url.endsWith('/healthz')) { failNext = false; throw new Error('closed'); }
      log.push(`${req.method} ${new URL(req.url).pathname}`);
      return new Response(JSON.stringify(Object.fromEntries(req.headers)));
    } }),
  };
  const ctx = { container, exports: { BackupStore: () => ({}) }, blockConcurrencyWhile: (f) => f(),
    storage: { get: async (k) => data.get(k), put: async (k, v) => { data.set(k, v); } } };
  return { log, data, ctx, container, env, open: () => new App(ctx, env), fail: () => { failNext = true; } };
}
const visit = (method = 'GET') => new Request('https://stock.example.com/api/x', { method, headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1' } });

test('starts once, with a stable key, the visited address and the real client IP', async () => {
  const s = setup({ DATABASE_URL: 'postgres://db' });
  const app = s.open();
  await app.keepAlive();
  assert.deepEqual(s.log, [], 'waits for the first visit, which gives the address');
  const [res] = await Promise.all([app.fetch(visit()), app.fetch(visit())]);
  assert.equal(s.log.filter((l) => l === 'start').length, 1);
  const headers = await res.json();
  assert.equal(headers['x-forwarded-for'], '203.0.113.9');
  assert.equal(headers['x-forwarded-proto'], 'https');
  assert.equal(s.container.options.env.APP_URL, 'https://stock.example.com');
  assert.match(s.container.options.env.APP_ENCRYPTION_KEY, /^[0-9a-f]{64}$/);
  assert.equal(s.data.get('encryptionKey'), s.container.options.env.APP_ENCRYPTION_KEY);
});

test('replaces the container after a deployment or a changed secret, and only then', async () => {
  const s = setup({ DATABASE_URL: 'postgres://db' });
  await s.open().fetch(visit());
  const key = s.container.options.env.APP_ENCRYPTION_KEY;
  await s.open().keepAlive();
  assert.equal(s.log.filter((l) => l === 'start').length, 1);
  s.container.images.app = 'image-2';
  await s.open().keepAlive();
  s.env.SALLA_CLIENT_ID = 'new';
  await s.open().keepAlive();
  assert.equal(s.log.filter((l) => l === 'start').length, 3);
  assert.equal(s.log.filter((l) => l === 'signal 15').length, 2);
  assert.equal(s.container.options.env.SALLA_CLIENT_ID, 'new');
  assert.equal(s.container.options.env.APP_ENCRYPTION_KEY, key);
});

test('repeats a read after a lost connection, never a write', async () => {
  const s = setup({ DATABASE_URL: 'postgres://db' });
  const app = s.open();
  await app.fetch(visit());
  s.fail();
  assert.equal((await app.fetch(visit())).status, 200);
  s.fail();
  await assert.rejects(app.fetch(visit('POST')), /closed/);
});

test('says what is missing without a database, and keeps only recent backups', async () => {
  assert.equal((await worker.fetch(visit(), {}, {})).status, 503);
  const puts = [], deleted = [];
  const env = { BACKUPS: {
    put: async (k) => { puts.push(k); }, delete: async (k) => { deleted.push(...k); },
    list: async () => ({ objects: [{ key: 'ssm-old.dump', uploaded: new Date(0) }, { key: 'ssm-new.dump', uploaded: new Date() }] }),
  } };
  const put = (name) => new BackupStore({}, env).fetch(new Request(`http://backups.internal/${name}`, { method: 'PUT', body: 'x' }));
  assert.equal((await put('../other')).status, 400);
  assert.equal((await put('ssm-1.dump')).status, 204);
  assert.deepEqual([puts, deleted], [['ssm-1.dump'], ['ssm-old.dump']]);
});
