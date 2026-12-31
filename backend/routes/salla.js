import express, { Router } from 'express';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { sha256, hmacSha256, safeEqual } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { query } from '../db.js';
import { allow, requireUser } from '../middleware/auth.js';
import { authorizeUrl, connect, disconnect, newState } from '../salla/client.js';
import { resolveOutbox } from '../salla/outbox.js';
import { startSync, syncStatus } from '../salla/sync.js';
import { receive, retryEvent } from '../salla/webhooks.js';
import { invalidate } from '../engine/dataset.js';

/** Mounted before the session and JSON middleware: the signature covers the raw bytes. */
export const webhook = Router();
webhook.post('/salla/webhook', express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
  const { status, ...body } = await receive(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.headers);
  res.status(status).json(body);
});

export const router = Router();
const COOKIE = 'ssm_oauth';
// The state is tied to the session that started the connection.
const seal = (state, req) => `${state}.${hmacSha256(req.user.token_hash, state)}`;

router.get('/salla/status', requireUser, async (_req, res) => {
  const s = await syncStatus();
  res.json({ ...s, webhook_url: `${config.appUrl}/api/salla/webhook`, callback_url: `${config.appUrl}/api/salla/callback`, webhook_secret: Boolean(config.salla.webhookSecret), missing: [['SALLA_CLIENT_ID', config.salla.clientId], ['SALLA_CLIENT_SECRET', config.salla.clientSecret], ['SALLA_WEBHOOK_SECRET', config.salla.webhookSecret], ['APP_ENCRYPTION_KEY', config.encryptionKey]].filter(([, v]) => !v).map(([k]) => k) });
});
router.post('/salla/connect', requireUser, allow('salla.connect'), async (req, res) => {
  const state = sha256(newState()).slice(0, 40);
  const url = authorizeUrl(state);
  res.cookie(COOKIE, seal(state, req), { httpOnly: true, sameSite: 'lax', secure: config.appUrl.startsWith('https://'), maxAge: 600_000, path: '/api/salla' });
  res.json({ url });
});
router.get('/salla/callback', requireUser, allow('salla.connect'), async (req, res) => {
  const cookie = /(?:^|;\s*)ssm_oauth=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
  res.clearCookie(COOKIE, { path: '/api/salla' });
  const back = (result) => res.redirect(`/salla.html?result=${result}`);
  const { code, state } = req.query;
  if (typeof state !== 'string' || !safeEqual(decodeURIComponent(cookie), seal(state, req))) return back('bad_state');
  if (typeof code !== 'string') return back('denied');
  try {
    const store = await connect(code);
    await audit(req, 'salla.connect', 'salla', store.id);
    invalidate();
    await startSync('full', req.user.id).catch(() => {});
    return back('connected');
  } catch (err) {
    console.error('[salla] connect:', err.message);
    await query('UPDATE salla_connection SET last_error = $1', [err.message]);
    return back(['salla_wrong_store', 'salla_other_store'].includes(err.code) ? err.code : 'failed');
  }
});
router.post('/salla/disconnect', requireUser, allow('salla.connect'), async (req, res) => { await disconnect(); await audit(req, 'salla.disconnect', 'salla'); res.json({ ok: true }); });
router.post('/salla/sync', requireUser, allow('sync'), async (req, res) => { await startSync(req.body.type ?? 'full', req.user.id); await audit(req, 'salla.sync', 'salla', null, { type: req.body.type ?? 'full' }); res.status(202).json({ ok: true }); });
router.post('/salla/events/:id/retry', requireUser, allow('sync'), async (req, res) => { await retryEvent(Number(req.params.id)); res.json({ ok: true }); });
router.post('/salla/outbox/:id/:action', requireUser, allow('sync'), async (req, res) => {
  if (!['retry', 'cancel'].includes(req.params.action)) throw notFound();
  await resolveOutbox(Number(req.params.id), req.params.action);
  await audit(req, `outbox.${req.params.action}`, 'outbox', req.params.id);
  res.json({ ok: true });
});
