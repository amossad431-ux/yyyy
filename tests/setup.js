import { createHmac } from 'node:crypto';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://ssm:ssm@localhost:5432/ssm_test';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('The tests erase their database: its name must contain "test"');
Object.assign(process.env, { APP_ENCRYPTION_KEY: 'a'.repeat(64), SALLA_CLIENT_ID: 'client', SALLA_CLIENT_SECRET: 'secret', SALLA_WEBHOOK_SECRET: 'hook-secret', SALLA_MERCHANT_ID: '', SALLA_MIN_INTERVAL_MS: '0', SETUP_TOKEN: 'setup-me', ANTHROPIC_API_KEY: '', SMTP_HOST: '', APP_URL: 'http://localhost:3000', TRUST_PROXY: '0' });

/** Empty database + fake store + running app. Modules are loaded after the environment is set. */
export async function boot(store) {
  const url = await store.listen();
  process.env.SALLA_API_URL = url; process.env.SALLA_ACCOUNTS_URL = url;
  const db = await import('../backend/db.js');
  await db.query('DROP SCHEMA public CASCADE'); await db.query('CREATE SCHEMA public');
  await (await import('../backend/migrate.js')).migrate();
  const { createApp } = await import('../backend/app.js');
  const server = await new Promise((r) => { const x = createApp().listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    const call = async (method, path, body, { raw, headers = {} } = {}) => {
      const res = await fetch(`${base}/api${path}`, { method, redirect: 'manual', headers: { 'x-requested-with': 'ssm', cookie, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
      const jar = new Map(cookie.split('; ').filter(Boolean).map((c) => c.split(/=(.*)/s)));
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/s); jar.set(k, v); }
      cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const type = res.headers.get('content-type') ?? '';
      return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { get: (p, o) => call('GET', p, null, o), post: (p, b = {}, o) => call('POST', p, b, o), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
  };
  const hook = (event, data, { secret = 'hook-secret', merchant = store.storeId } = {}) => {
    const raw = JSON.stringify({ event, merchant, created_at: new Date().toISOString(), data });
    return fetch(`${base}/api/salla/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-salla-security-strategy': 'Signature', 'x-salla-signature': createHmac('sha256', secret).update(raw).digest('hex') }, body: raw });
  };
  const stop = async () => { server.closeAllConnections(); await new Promise((r) => { server.close(r); }); await store.close(); await db.pool.end(); };
  return { base, client, hook, stop, db, server };
}
/** Goes through the real OAuth steps in the browser's place. */
export async function connect(c) {
  const { body: { url } } = await c.post('/salla/connect');
  const res = await c.get(`/salla/callback?code=good-code&state=${new URL(url).searchParams.get('state')}`);
  return res.headers.get('location');
}
