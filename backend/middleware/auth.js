import { one, query } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { AppError, forbidden } from '../lib/errors.js';
import { config } from '../config.js';

export const ROLES = {
  owner: ['*'],
  inventory_manager: ['finance.view', 'inventory.request', 'inventory.approve', 'items.edit', 'alerts.manage', 'recovery.request', 'recovery.approve', 'suppliers.edit', 'po.create', 'po.receive', 'import', 'export', 'sync'],
  purchasing_manager: ['finance.view', 'items.edit', 'alerts.manage', 'suppliers.edit', 'po.create', 'po.approve', 'po.receive', 'import', 'export'],
  warehouse: ['inventory.request', 'po.receive', 'alerts.manage'],
  accountant: ['finance.view', 'export', 'activity.view'],
};
export const permissionsOf = (role) => ROLES[role];
const can = (role, permission) => ROLES[role]?.includes('*') || ROLES[role]?.includes(permission) || false;

const COOKIE = 'ssm_session';
const MAX_AGE = 7 * 86400;

export async function startSession(req, res, userId) {
  const token = randomToken();
  await query(`INSERT INTO sessions (token_hash, user_id, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5))`,
    [sha256(token), userId, req.ip, (req.get('user-agent') ?? '').slice(0, 300), MAX_AGE]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.appUrl.startsWith('https://'), maxAge: MAX_AGE * 1000, path: '/' });
}

const cookieOf = (req) => (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

export async function endSession(req, res) {
  const token = cookieOf(req);
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  res.clearCookie(COOKIE, { path: '/' });
}

export async function loadUser(req, _res, next) {
  const token = cookieOf(req);
  req.can = () => false;
  if (token) {
    const user = await one(`SELECT u.id, u.name, u.email, u.role, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active`, [sha256(token)]);
    if (user) {
      req.user = user;
      req.can = (permission) => can(user.role, permission);
    }
  }
  next();
}

export const requireUser = (req, _res, next) => next(req.user ? undefined : new AppError(401, 'login_required'));
export const allow = (permission) => (req, _res, next) => next(req.can(permission) ? undefined : forbidden());

/** Browsers cannot add this header to a cross-site form or image, so it stops request forgery. */
export const requireAppHeader = (req, _res, next) =>
  next(['GET', 'HEAD'].includes(req.method) || req.get('x-requested-with') === 'ssm' ? undefined : new AppError(403, 'bad_origin'));

const MONEY = new Set(['cost', 'cost_source', 'margin', 'stock_value', 'purchase_price', 'invested', 'capital', 'trapped', 'loss', 'unit_cost', 'total', 'unit_profit',
  'revenue_total', 'profit_total', 'cost_value', 'sales_value', 'potential_profit', 'slow_capital', 'recoverable', 'incoming_value', 'impact']);
const isMoney = (k) => MONEY.has(k) || /^(revenue|profit)(_|$)/.test(k);

/** Removes costs and profit from responses for roles that may not see them. */
export function hideMoney(req, res, next) {
  if (!req.user || req.can('finance.view')) return next();
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object' || v instanceof Date) return v;
    if (v.k && v.p && 'money' in v.p) return { ...v, k: 'hidden', p: {} };
    return Object.fromEntries(Object.entries(v).filter(([k]) => !isMoney(k)).map(([k, x]) => [k, strip(x)]));
  };
  const json = res.json.bind(res);
  res.json = (body) => json(strip(body));
  next();
}
