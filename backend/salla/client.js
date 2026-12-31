import { config, sallaConfigured } from '../config.js';
import { one, query, tx } from '../db.js';
import { decrypt, encrypt, randomToken } from '../lib/crypto.js';
import { bad } from '../lib/errors.js';

export class SallaError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}
/** The store must be connected again by a person: retrying cannot help. */
export class SallaAuthError extends SallaError {}

const SCOPES = 'offline_access products.read_write orders.read';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

export function authorizeUrl(state) {
  if (!sallaConfigured()) throw bad('salla_not_configured');
  const q = new URLSearchParams({ client_id: config.salla.clientId, response_type: 'code', redirect_uri: `${config.appUrl}/api/salla/callback`, scope: SCOPES, state });
  return `${config.salla.accountsUrl}/oauth2/auth?${q}`;
}
export const newState = randomToken;

async function tokenRequest(params) {
  let res;
  try {
    res = await fetch(`${config.salla.accountsUrl}/oauth2/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: config.salla.clientId, client_secret: config.salla.clientSecret, ...params }), signal: AbortSignal.timeout(20_000),
    });
  } catch (err) { throw new SallaError(`token endpoint unreachable: ${err.message}`); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const message = `token request refused (HTTP ${res.status}${body.error ? `, ${body.error}` : ''})`;
    throw res.status >= 400 && res.status < 500 && res.status !== 429 ? new SallaAuthError(message, res.status) : new SallaError(message, res.status);
  }
  return body;
}

const expiry = (t) => {
  // Salla sends `expires` as a number of seconds from the token endpoint, but as a unix time in app.store.authorize.
  const n = Number(t.expires_in ?? t.expires);
  if (!(n > 0)) return new Date(Date.now() + 13 * 86400_000);
  return new Date(n > 1e9 ? n * 1000 : Date.now() + n * 1000);
};

/** Stores tokens encrypted, but only after Salla has confirmed which store they belong to. */
export async function saveTokens(tokens) {
  const headers = { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json' };
  const get = async (url) => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    return { status: res.status, data: res.ok ? (await res.json().catch(() => ({}))).data : null };
  };
  // The user info endpoint needs no scope, so it always tells which store the token belongs to.
  const user = await get(`${config.salla.accountsUrl}/oauth2/user/info`);
  const store = user.data?.merchant ?? user.data?.store;
  if (!store?.id) throw new SallaError(`user info refused (HTTP ${user.status})`, user.status);
  if (config.salla.merchantId && String(store.id) !== config.salla.merchantId) throw bad('salla_wrong_store');
  const old = await one('SELECT merchant_id FROM salla_connection');
  // Mixing two stores in one database would corrupt every number.
  if (old.merchant_id && old.merchant_id !== Number(store.id)) throw bad('salla_other_store');
  const currency = (await get(`${config.salla.apiUrl}/store/info`)).data?.currency ?? (await get(`${config.salla.apiUrl}/products?per_page=1`)).data?.[0]?.price?.currency ?? null;
  await query(`UPDATE salla_connection SET merchant_id = $1, store_name = $2, store_domain = $3, currency = $4, access_token_enc = $5, refresh_token_enc = $6, token_expires_at = $7, scope = $8,
    status = 'connected', last_error = NULL, last_ok_at = now(), connected_at = now(), updated_at = now()`,
  [store.id, store.name ?? null, store.domain ?? null, currency, encrypt(tokens.access_token), tokens.refresh_token ? encrypt(tokens.refresh_token) : null, expiry(tokens), tokens.scope ?? null]);
  return store;
}

export const connect = async (code) => saveTokens(await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: `${config.appUrl}/api/salla/callback` }));

export const disconnect = () => query("UPDATE salla_connection SET status = 'disconnected', access_token_enc = NULL, refresh_token_enc = NULL, token_expires_at = NULL, last_error = NULL, updated_at = now()");

/** Refresh tokens work once, so the refresh happens under a row lock and the new pair is saved at once. */
async function accessToken(rejected) {
  try {
    return await tx(async (c) => {
      const conn = (await c.query('SELECT * FROM salla_connection FOR UPDATE')).rows[0];
      if (!conn.access_token_enc) throw new SallaAuthError('store not connected');
      const current = decrypt(conn.access_token_enc);
      if (current !== rejected && conn.token_expires_at > new Date(Date.now() + 10 * 60_000)) return current;
      if (!conn.refresh_token_enc) {
        if (current !== rejected && conn.token_expires_at > new Date()) return current;
        throw new SallaAuthError('access token expired and there is no refresh token');
      }
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(conn.refresh_token_enc) });
      await c.query('UPDATE salla_connection SET access_token_enc = $1, refresh_token_enc = $2, token_expires_at = $3, updated_at = now()',
        [encrypt(t.access_token), t.refresh_token ? encrypt(t.refresh_token) : conn.refresh_token_enc, expiry(t)]);
      return t.access_token;
    });
  } catch (err) {
    if (err instanceof SallaAuthError) await query("UPDATE salla_connection SET status = 'error', last_error = $1, updated_at = now() WHERE status = 'connected'", [err.message]);
    throw err;
  }
}

let next = 0; // earliest time of the next request
async function slot() {
  const at = Math.max(Date.now(), next);
  next = at + Number(process.env.SALLA_MIN_INTERVAL_MS ?? 550); // the lowest plan allows 120 a minute
  if (at > Date.now()) await sleep(at - Date.now());
}

/** One API call. Waits its turn, refreshes the token once on 401 and retries what is worth retrying. */
export async function api(method, path, { query: params, body } = {}) {
  if (!sallaConfigured()) throw new SallaAuthError('Salla credentials are not configured');
  const url = `${config.salla.apiUrl}${path}${params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v != null))}` : ''}`;
  let token = await accessToken(), refreshed = false;
  for (let attempt = 1; ; attempt++) {
    await slot();
    let res;
    try {
      res = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      if (attempt >= 4) throw new SallaError(`${method} ${path}: ${err.message}`);
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (res.headers.get('x-ratelimit-remaining') === '0') next = Math.max(next, Date.now() + 1000 * Math.min(Number(res.headers.get('retry-after')) || 5, 60));
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (!json) throw new SallaError(`${method} ${path}: the reply is not JSON`);
      return json;
    }
    if (res.status === 401 && !refreshed) { refreshed = true; token = await accessToken(token); continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(1000 * (res.status === 429 ? Math.min(Number(res.headers.get('retry-after')) || 5, 60) : 2 ** attempt));
      continue;
    }
    const json = await res.json().catch(() => ({}));
    const detail = json.error?.message ?? json.error?.code ?? '';
    const error = `${method} ${path}: HTTP ${res.status} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.trim();
    if (res.status === 401) {
      await query("UPDATE salla_connection SET status = 'error', last_error = $1, updated_at = now()", [error]);
      throw new SallaAuthError(error, 401);
    }
    throw new SallaError(error, res.status);
  }
}

/** Every row of a paged list, one page at a time. */
export async function* pages(path, params = {}) {
  for (let page = 1; ; page++) {
    const json = await api('GET', path, { query: { ...params, page, per_page: 50 } });
    const list = json.data ?? [];
    yield { list, pagination: json.pagination ?? {} };
    if (!json.pagination) return; // some lists, such as order lines, come whole
    const last = json.pagination.totalPages;
    if (!list.length || (last != null ? page >= last : list.length < (json.pagination.perPage ?? 50))) return;
  }
}
