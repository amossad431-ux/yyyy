import express from 'express';
import helmet from 'helmet';
import { join } from 'node:path';
import { config } from './config.js';
import { pool } from './db.js';
import { AppError } from './lib/errors.js';
import { hideMoney, loadUser, requireAppHeader, requireUser } from './middleware/auth.js';
import { router as auth } from './routes/auth.js';
import { router as business } from './routes/business.js';
import { router as inventory } from './routes/inventory.js';
import { router as salla, webhook } from './routes/salla.js';

const root = join(import.meta.dirname, '..');
const vendor = (path) => express.static(join(root, 'node_modules', path), { maxAge: '7d', index: false });

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  const https = config.appUrl.startsWith('https://');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'https:'], fontSrc: ["'self'"], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: https ? [] : null } },
    strictTransportSecurity: https ? undefined : false, crossOriginEmbedderPolicy: false,
  }));

  app.get('/healthz', async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); });
  app.use('/vendor/chart.js', vendor('chart.js/dist'));
  app.use('/vendor/fontawesome', vendor('@fortawesome/fontawesome-free'));
  app.use('/vendor/plex', vendor('@fontsource/ibm-plex-sans-arabic'));
  app.use(express.static(join(root, 'public'), { extensions: ['html'], setHeaders: (res) => res.set('cache-control', 'no-cache') }));

  const api = express.Router();
  api.use((_req, res, next) => { res.set('cache-control', 'no-store'); next(); });
  api.use(webhook);
  api.use(requireAppHeader);
  // Uploads are read by their own route.
  api.use((req, res, next) => (/^\/import\//.test(req.path) ? next() : express.json({ limit: '1mb' })(req, res, next)));
  api.use((req, _res, next) => { req.body ??= {}; next(); });
  api.use(loadUser, hideMoney);
  api.use(auth, salla);
  api.use(requireUser, inventory, business);
  api.use((_req, _res, next) => next(new AppError(404, 'not_found')));
  app.use('/api', api);
  app.use((_req, res) => res.status(404).sendFile(join(root, 'public', '404.html')));

  app.use((err, req, res, _next) => {
    if (res.headersSent) return res.destroy();
    if (err instanceof AppError) return res.status(err.status).json({ error: err.code, params: err.params });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', params: {} });
    if (err.type?.startsWith('entity.') || err instanceof SyntaxError || err instanceof URIError || ['22P02', '22003', '22007', '22008'].includes(err.code)) return res.status(400).json({ error: 'invalid_request', params: {} });
    if (err.code === '23503') return res.status(409).json({ error: 'in_use', params: {} });
    console.error(`[http] ${req.method} ${req.path}`, err);
    res.status(500).json({ error: 'server', params: {} });
  });
  return app;
}
