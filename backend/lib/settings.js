import { query, rows } from '../db.js';
import { bad } from './errors.js';

const STATUSES = ['payment_pending', 'under_review', 'in_progress', 'completed', 'shipped', 'delivering', 'delivered', 'canceled', 'deleted', 'restored', 'restoring', 'request_quote'];
const int = (def, min, max) => ({ def, type: 'int', min, max });
const num = (def, min, max) => ({ def, type: 'num', min, max });
const bool = (def) => ({ def, type: 'bool' });
const pick = (def, options) => ({ def, type: 'pick', options });
const multi = (def, options) => ({ def, type: 'multi', options });
const text = (def, max = 500) => ({ def, type: 'text', max });

/** Every configurable value, its default and its limits. The settings page is generated from this. */
export const SCHEMA = {
  general: {
    timezone: text('Asia/Riyadh', 60),
    default_language: pick('ar', ['ar', 'en']),
    display_currency: text('', 3),          // empty = the store's own currency
    display_rate: num(1, 0.000001, 1000000), // 1 store currency = N display currency
  },
  classification: {
    new_days: int(30, 0, 365),
    fast_min_units_30d: int(4, 1, 100000),
    fast_min_active_weeks: int(2, 1, 13),
    normal_min_units_90d: int(3, 1, 100000),
    slow_idle_days: int(45, 1, 365),
    slow_coverage_days: int(180, 1, 3650),
    decline_percent: int(50, 1, 100),
    dead_days_1: int(60, 1, 3650),
    dead_days_2: int(90, 1, 3650),
    dead_days_3: int(120, 1, 3650),
  },
  restock: {
    default_lead_time_days: int(14, 0, 365),
    service_level_z: num(1.28, 0, 4),
    default_low_stock: int(2, 0, 100000),
    max_coverage_days: int(120, 1, 3650),
    min_margin_percent: num(20, 0, 99),
    monthly_budget: num(0, 0, 1e9),          // 0 = no limit
  },
  recovery: {
    discount_1: int(15, 0, 95),
    discount_2: int(25, 0, 95),
    discount_3: int(40, 0, 95),
    bundle_discount: int(15, 0, 90),
    liquidation_percent_of_cost: int(70, 0, 100),
    assumed_sell_through_discount: int(50, 0, 100),
    assumed_sell_through_liquidation: int(80, 0, 100),
    assumed_bundle_attach: int(20, 0, 100),
    holding_cost_percent_year: num(20, 0, 100),
  },
  inventory: {
    mode: pick('salla', ['salla', 'app']),
    push_to_salla: bool(true),
    deduct_statuses: multi(['under_review', 'in_progress', 'completed', 'shipped', 'delivering', 'delivered'], STATUSES),
    restore_statuses: multi(['canceled', 'deleted', 'restored'], STATUSES),
    reserved_statuses: multi(['under_review', 'in_progress'], STATUSES),
    adjustment_approval_units: int(10, 0, 100000),
    po_approval_limit: num(5000, 0, 1e9),
  },
  sales: {
    sale_statuses: multi(['under_review', 'in_progress', 'completed', 'shipped', 'delivering', 'delivered'], STATUSES),
    returned_statuses: multi(['restored', 'restoring'], STATUSES),
    void_statuses: multi(['canceled', 'deleted'], STATUSES),
  },
  sync: {
    interval_minutes: int(15, 5, 1440),
    history_days: int(365, 90, 1825),
  },
  notifications: {
    email_enabled: bool(false),
    email_recipients: text(''),
    telegram_enabled: bool(false),
    telegram_chat_id: text('', 60),
    slack_enabled: bool(false),
    min_priority: pick('HIGH', ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
    report_hour: int(7, 0, 23),
    send_daily: bool(true),
    send_weekly: bool(true),
    send_monthly: bool(true),
  },
};

const defaults = () => Object.fromEntries(Object.entries(SCHEMA).map(([g, fields]) => [g, Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.def]))]));

let cache;
export async function getSettings() {
  if (cache) return cache;
  const out = defaults();
  for (const { key, value } of await rows('SELECT key, value FROM settings')) {
    if (out[key]) for (const k of Object.keys(out[key])) if (k in value) out[key][k] = value[k];
  }
  return (cache = out);
}
export const clearSettingsCache = () => { cache = undefined; };

function clean(group, key, value) {
  const f = SCHEMA[group][key];
  const fail = () => { throw bad('invalid_setting', { field: `${group}.${key}` }); };
  switch (f.type) {
    case 'int': case 'num': {
      const n = Number(value);
      if (value === '' || !Number.isFinite(n) || n < f.min || n > f.max || (f.type === 'int' && !Number.isInteger(n))) fail();
      return n;
    }
    case 'bool': return typeof value === 'boolean' ? value : fail();
    case 'pick': return f.options.includes(value) ? value : fail();
    case 'multi': return Array.isArray(value) && value.every((v) => f.options.includes(v)) ? [...new Set(value)] : fail();
    default: {
      if (typeof value !== 'string' || value.length > f.max) fail();
      if (key === 'timezone') try { new Intl.DateTimeFormat('en', { timeZone: value }); } catch { fail(); }
      if (key === 'display_currency' && value && !/^[A-Z]{3}$/.test(value)) fail();
      return value.trim();
    }
  }
}

export async function updateSettings(patch, userId) {
  const current = structuredClone(await getSettings());
  for (const [group, fields] of Object.entries(patch ?? {})) {
    if (!SCHEMA[group]) throw bad('invalid_setting', { field: group });
    for (const [key, value] of Object.entries(fields)) {
      if (!SCHEMA[group][key]) throw bad('invalid_setting', { field: `${group}.${key}` });
      current[group][key] = clean(group, key, value);
    }
  }
  const c = current.classification;
  if (!(c.dead_days_1 < c.dead_days_2 && c.dead_days_2 < c.dead_days_3)) throw bad('invalid_dead_order');
  for (const lists of [[current.sales, ['sale_statuses', 'returned_statuses', 'void_statuses']], [current.inventory, ['deduct_statuses', 'restore_statuses']]]) {
    const all = lists[1].flatMap((k) => lists[0][k]);
    if (new Set(all).size !== all.length) throw bad('status_in_two_lists');
  }
  for (const group of Object.keys(patch)) {
    await query(`INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,$3)
      ON CONFLICT (key) DO UPDATE SET value = $2, updated_by = $3, updated_at = now()`, [group, JSON.stringify(current[group]), userId ?? null]);
  }
  clearSettingsCache();
  return getSettings();
}

/** Small internal values (sync cursors, baseline date) that are not user settings. */
export const getState = async (key) => (await rows('SELECT value FROM settings WHERE key = $1', [`state:${key}`]))[0]?.value ?? null;
export const setState = (key, value) => query(`INSERT INTO settings (key, value) VALUES ($1,$2)
  ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()`, [`state:${key}`, JSON.stringify(value)]);
