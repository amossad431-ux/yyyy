import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { aiConfigured, config } from '../config.js';
import { one, query, rows, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword, randomToken, safeEqual, verifyPassword } from '../lib/crypto.js';
import { AppError, bad, conflict, notFound } from '../lib/errors.js';
import { getSettings } from '../lib/settings.js';
import { ROLES, allow, endSession, permissionsOf, requireUser, startSession } from '../middleware/auth.js';

export const router = Router();
const limiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true, handler: (_q, res) => res.status(429).json({ error: 'too_many_attempts', params: {} }) });

const needsSetup = async () => !(await one('SELECT 1 FROM users LIMIT 1'));
let setupToken = config.setupToken;
/** Prints a one-time setup code when there is no user yet and none was configured. */
export async function announceSetup() {
  if (!await needsSetup() || setupToken) return;
  setupToken = randomToken().slice(0, 24);
  console.log(`[setup] No users yet. Open ${config.appUrl} and enter this setup code: ${setupToken}`);
}

const clean = ({ name, email, password }, needPassword = true) => {
  const out = { name: String(name ?? '').trim().slice(0, 100), email: String(email ?? '').trim().toLowerCase().slice(0, 200) };
  if (!out.name) throw bad('name_required');
  if (!/^\S+@\S+\.\S+$/.test(out.email)) throw bad('email_invalid');
  if (needPassword || password) {
    if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw bad('password_short', { min: 10 });
    out.password = password;
  }
  return out;
};
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role });

router.get('/session', async (req, res) => {
  const { general } = await getSettings();
  const base = { needs_setup: !req.user && await needsSetup(), language: general.default_language };
  if (!req.user) return res.json(base);
  const [conn, alerts] = await Promise.all([one('SELECT status, store_name, currency, last_ok_at, last_error FROM salla_connection'), one("SELECT count(*)::int AS n FROM alerts WHERE status = 'open'")]);
  res.json({
    ...base, user: publicUser(req.user), permissions: permissionsOf(req.user.role), store: conn.store_name, currency: conn.currency || 'SAR',
    display_currency: general.display_currency, display_rate: general.display_rate, connection: conn.status, last_ok_at: conn.last_ok_at, open_alerts: alerts.n, ai: aiConfigured(),
  });
});

router.post('/setup', limiter, async (req, res) => {
  if (!setupToken || !safeEqual(String(req.body.token ?? ''), setupToken)) throw new AppError(403, 'setup_token');
  const u = clean(req.body);
  const hash = await hashPassword(u.password);
  const user = await tx(async (c) => {
    await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
    if ((await c.query('SELECT 1 FROM users LIMIT 1')).rowCount) throw conflict('setup_done');
    return (await c.query("INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'owner') RETURNING *", [u.name, u.email, hash])).rows[0];
  });
  await startSession(req, res, user.id);
  await audit({ user, ip: req.ip }, 'user.setup', 'user', user.id);
  res.status(201).json(publicUser(user));
});

// Compared against when the email is unknown, so that both cases take the same time.
const decoy = hashPassword(randomToken());
router.post('/login', limiter, async (req, res) => {
  const user = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [String(req.body.email ?? '').trim()]);
  const ok = await verifyPassword(String(req.body.password ?? '').slice(0, 200), user?.password_hash ?? await decoy);
  if (!ok || !user?.active) {
    if (user) await audit({ user, ip: req.ip }, 'user.login_failed', 'user', user.id);
    throw new AppError(401, 'login_failed');
  }
  await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
  await startSession(req, res, user.id);
  await audit({ user, ip: req.ip }, 'user.login', 'user', user.id);
  res.json(publicUser(user));
});

router.post('/logout', async (req, res) => { await endSession(req, res); res.json({ ok: true }); });

router.post('/password', requireUser, limiter, async (req, res) => {
  const user = await one('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!await verifyPassword(String(req.body.current ?? '').slice(0, 200), user.password_hash)) throw bad('password_wrong');
  const { password } = clean({ ...user, password: req.body.password });
  await query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(password)]);
  await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, req.user.token_hash]);
  await audit(req, 'user.password', 'user', user.id);
  res.json({ ok: true });
});

const owner = [requireUser, allow('users.manage')];
router.get('/users', owner, async (_req, res) => res.json(await rows('SELECT id, name, email, role, active, last_login_at, created_at FROM users ORDER BY id')));

const role = (v) => { if (!Object.hasOwn(ROLES, v)) throw bad('role_invalid'); return v; };
const unique = (err) => { throw err.code === '23505' ? conflict('email_taken') : err; };
router.post('/users', owner, async (req, res) => {
  const u = clean(req.body);
  const user = await one('INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING *', [u.name, u.email, await hashPassword(u.password), role(req.body.role)]).catch(unique);
  await audit(req, 'user.create', 'user', user.id, { role: user.role });
  res.status(201).json(publicUser(user));
});
router.put('/users/:id', owner, async (req, res) => {
  const u = clean(req.body, false);
  const active = req.body.active !== false, id = Number(req.params.id);
  const hash = u.password ? await hashPassword(u.password) : null;
  const user = await tx(async (c) => {
    await c.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const row = (await c.query('UPDATE users SET name = $2, email = $3, role = $4, active = $5, password_hash = COALESCE($6, password_hash) WHERE id = $1 RETURNING *', [id, u.name, u.email, role(req.body.role), active, hash])).rows[0];
    if (!row) throw notFound();
    if (!(await c.query("SELECT 1 FROM users WHERE role = 'owner' AND active LIMIT 1")).rowCount) throw conflict('last_owner');
    if (!active || hash) await c.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [id, active ? req.user.token_hash : '']);
    await audit(req, 'user.update', 'user', id, { role: row.role, active, password: Boolean(hash) }, c);
    return row;
  }).catch(unique);
  res.json({ ...publicUser(user), active: user.active });
});
