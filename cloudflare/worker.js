import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';

const PORT = 3000;
const IDLE_MS = 10 * 60_000; // the cron trigger calls every minute, so the app never gets this idle
const PASSED = ['DATABASE_URL', 'SETUP_TOKEN', 'SALLA_CLIENT_ID', 'SALLA_CLIENT_SECRET', 'SALLA_WEBHOOK_SECRET', 'SALLA_MERCHANT_ID',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
  'TELEGRAM_BOT_TOKEN', 'SLACK_WEBHOOK_URL', 'BACKUP_KEEP_DAYS'];

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const page = (status, ar, en) => new Response(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Smart Stock Manager</title>
<body style="font:18px/1.7 system-ui;max-width:34rem;margin:15vh auto;padding:0 1rem;color:#0f1f3d"><h1 style="font-size:1.4rem">Smart Stock Manager</h1><p>${ar}</p><p lang="en" dir="ltr">${en}</p>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '30' } });

/** Receives the daily database dumps from the container and keeps them in R2. Not reachable from the internet. */
export class BackupStore extends WorkerEntrypoint {
  async fetch(request) {
    const name = new URL(request.url).pathname.slice(1);
    if (request.method !== 'PUT' || !/^ssm-[\w-]+\.dump$/.test(name) || !request.body) return new Response('Bad request', { status: 400 });
    await this.env.BACKUPS.put(name, request.body);
    const limit = Date.now() - Number(this.env.BACKUP_KEEP_DAYS || 14) * 86400_000;
    let cursor;
    do {
      const list = await this.env.BACKUPS.list({ prefix: 'ssm-', cursor });
      const old = list.objects.filter((o) => o.key !== name && o.uploaded.getTime() < limit).map((o) => o.key);
      if (old.length) await this.env.BACKUPS.delete(old);
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
    return new Response(null, { status: 204 });
  }
}

/** Runs the one app container. */
export class App extends DurableObject {
  #starting;
  #running = false;

  constructor(ctx, env) {
    super(ctx, env);
    if (ctx.container.running) ctx.blockConcurrencyWhile(() => this.#attach());
  }

  async fetch(request) {
    const url = new URL(request.url);
    // The address of the first visit is the app's address, unless APP_URL names another one such as a custom domain.
    if (!this.env.APP_URL && !await this.ctx.storage.get('origin')) await this.ctx.storage.put('origin', url.origin);
    try { if (!this.#running || !this.ctx.container.running) await this.#ready(); } catch (err) {
      console.error('The app did not start:', err.message);
      return page(503, 'النظام بيبدأ دلوقتي. جرب تاني بعد دقيقة. لو فضلت الرسالة، راجع DATABASE_URL وسجل Logs.', 'The app is starting. Try again in a minute. If this message stays, check DATABASE_URL and the logs.');
    }
    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? '');
    headers.set('x-forwarded-proto', 'https');
    const send = () => this.ctx.container.getTcpPort(PORT).fetch(new Request(`http://container${url.pathname}${url.search}`, new Request(request, { headers, redirect: 'manual' })));
    try { return await send(); } catch (err) {
      // The app can close an idle connection just as it is used again. Only reads are safe to repeat.
      if (!['GET', 'HEAD'].includes(request.method)) throw err;
      await this.#ready();
      return send();
    }
  }

  /** Called every minute. Does nothing until the first visit has given the app its address. */
  async keepAlive() {
    if (this.env.APP_URL || await this.ctx.storage.get('origin')) await this.#ready();
  }

  #ready() {
    this.#starting ??= this.#start().finally(() => { this.#starting = undefined; });
    return this.#starting;
  }

  async #start() {
    const { container } = this.ctx;
    const { env, version } = await this.#settings();
    if (container.running) {
      const info = await container.inspect();
      // Replaces the container after a new deployment or a changed secret.
      if (info?.labels?.version && info.labels.version !== version) await this.#stop();
    }
    if (!container.running) {
      this.#running = false;
      container.start({ image: container.images.app, instance: 'basic', enableInternet: true, env, labels: { version } });
      container.monitor().then(() => console.log('The app stopped'), (err) => console.error('The app stopped:', err.message));
      await this.#attach();
    }
    let last;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await container.getTcpPort(PORT).fetch('http://container/healthz', { signal: AbortSignal.timeout(5000) });
        await res.body?.cancel();
        if (res.ok) { this.#running = true; return; }
        last = new Error(`health check returned ${res.status}`);
      } catch (err) { last = err; }
      if (!container.running) break;
      await scheduler.wait(500);
    }
    throw last;
  }

  async #attach() {
    await this.ctx.container.interceptOutboundHttp('backups.internal', this.ctx.exports.BackupStore({}));
    await this.ctx.container.setInactivityTimeout(IDLE_MS);
  }

  async #stop() {
    this.#running = false;
    const { container } = this.ctx;
    container.signal(15);
    await Promise.race([container.monitor().catch(() => {}), scheduler.wait(20_000)]);
    if (container.running) await container.destroy();
  }

  async #settings() {
    const { storage, container } = this.ctx;
    let key = this.env.APP_ENCRYPTION_KEY || await storage.get('encryptionKey');
    if (!key) { key = hex(crypto.getRandomValues(new Uint8Array(32))); await storage.put('encryptionKey', key); }
    const env = {
      NODE_ENV: 'production', PORT: String(PORT), TRUST_PROXY: '1', APP_ENCRYPTION_KEY: key,
      APP_URL: this.env.APP_URL || await storage.get('origin'), BACKUP_UPLOAD_URL: 'http://backups.internal',
      ...Object.fromEntries(PASSED.filter((k) => this.env[k]).map((k) => [k, String(this.env[k])])),
    };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([container.images.app, env])));
    return { env, version: hex(digest).slice(0, 32) };
  }
}

// One object, so one container: near the store's customers and the European database regions.
const app = (ctx) => ctx.exports.App.getByName('app', { locationHint: 'weur' });

export default {
  async fetch(request, env, ctx) {
    if (!env.DATABASE_URL) return page(503, 'فاضل خطوة: ضيف DATABASE_URL في Settings ← Variables and Secrets.', 'One step left: add DATABASE_URL in Settings → Variables and Secrets.');
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) { url.protocol = 'https:'; return Response.redirect(url, 308); }
    return app(ctx).fetch(request);
  },
  async scheduled(_event, env, ctx) { if (env.DATABASE_URL) await app(ctx).keepAlive(); },
};
