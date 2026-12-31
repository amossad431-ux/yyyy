import { one, query, withLock } from '../db.js';
import { getSettings, getState, setState } from '../lib/settings.js';
import { dayIn } from '../lib/time.js';
import { refreshAlerts } from '../services/alerts.js';
import { backup } from '../services/backup.js';
import { notify } from '../services/notify.js';
import { buildReport } from '../services/reports.js';
import { reportPdf } from '../services/pdf.js';
import { isConnected, runSync } from '../salla/sync.js';
import { processOutbox } from '../salla/outbox.js';
import { processEvents } from '../salla/webhooks.js';
import { T } from '../../public/assets/js/i18n.js';

const hourIn = (tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

/** Runs `fn` once per store day, on whichever server gets there first. A failure is tried again an hour later. */
async function daily(name, today, fn) {
  await withLock(`daily:${name}`, async () => {
    const last = await getState(`daily:${name}`);
    if (last?.day === today && (last.ok || Date.now() - last.at < 3600_000)) return;
    try { await fn(); await setState(`daily:${name}`, { day: today, ok: true, at: Date.now() }); } catch (err) {
      console.error(`[job:${name}]`, err.message);
      await setState(`daily:${name}`, { day: today, ok: false, at: Date.now(), error: err.message });
    }
  });
}

/** Keeps today's row current, so the last write of a day is its closing stock. */
export const snapshot = (today) => query(`INSERT INTO stock_snapshots (day, item_id, available, cost, price)
  SELECT $1, i.id, i.available, i.cost, i.price FROM items i JOIN products p ON p.id = i.product_id WHERE i.is_active AND p.is_active AND NOT i.unlimited
  ON CONFLICT (day, item_id) DO UPDATE SET available = EXCLUDED.available, cost = EXCLUDED.cost, price = EXCLUDED.price`, [today]);

async function report(type, settings) {
  const r = await buildReport(type);
  const n = settings.notifications, lang = settings.general.default_language;
  if (!n[`send_${type}`]) return;
  const t = (k, p) => T(lang, k, p);
  const text = [`${t('rep.units')}: ${r.sales.units}`, `${t('rep.revenue')}: ${r.sales.revenue} ${r.currency}`, `${t('rep.actions')}: ${r.actions.today.length}`,
    ...r.actions.today.slice(0, 10).map((a) => `- ${[a.name, a.variant].filter(Boolean).join(' - ')}${a.quantity ? ` × ${a.quantity}` : ''}`)].join('\n');
  await notify(settings, { subject: `${t(`rep.${type}`)} ${r.end}`, text, attachments: [{ filename: `report-${type}-${r.end}.pdf`, content: await reportPdf(r, lang, true) }] });
}

async function minute() {
  const settings = await getSettings();
  const tz = settings.general.timezone, today = dayIn(new Date(), tz), hour = hourIn(tz);
  if (await isConnected()) {
    const last = await one("SELECT started_at FROM sync_runs ORDER BY id DESC LIMIT 1");
    if (!last || Date.now() - last.started_at > settings.sync.interval_minutes * 60_000) await runSync(last ? 'orders' : 'full');
    if (hour >= 3) await daily('full-sync', today, async () => { const r = await runSync('full'); if (r?.status !== 'success') throw new Error(r?.error ?? 'another sync is running'); });
  }
  if (!(await one('SELECT 1 FROM items LIMIT 1'))) return;
  await snapshot(today);
  if (hour >= settings.notifications.report_hour) {
    const day = new Date(`${today}T00:00:00Z`);
    await daily('report', today, () => report('daily', settings));
    if (day.getUTCDay() === 0) await daily('report-weekly', today, () => report('weekly', settings));
    if (day.getUTCDate() === 1) await daily('report-monthly', today, () => report('monthly', settings));
  }
  await daily('alerts', `${today}:${hour}`, refreshAlerts);
}
async function housekeeping() {
  const { general } = await getSettings();
  if (hourIn(general.timezone) >= 2) await daily('backup', dayIn(new Date(), general.timezone), backup);
  await query('DELETE FROM sessions WHERE expires_at < now()');
  await query("DELETE FROM import_batches WHERE created_at < now() - interval '30 days'");
  await query("DELETE FROM webhook_events WHERE status IN ('done','ignored') AND received_at < now() - interval '30 days'");
}

/** Each job waits for its previous run, so a slow one never overlaps with itself. */
function every(ms, name, fn) {
  let stopped = false, timer;
  const loop = async () => {
    try { await fn(); } catch (err) { console.error(`[job:${name}]`, err.message); }
    if (!stopped) timer = setTimeout(loop, ms);
  };
  timer = setTimeout(loop, 1000);
  return () => { stopped = true; clearTimeout(timer); };
}
export function startJobs() {
  const stops = [every(5000, 'events', processEvents), every(10_000, 'outbox', processOutbox), every(60_000, 'minute', minute), every(600_000, 'housekeeping', housekeeping)];
  return () => stops.forEach((s) => s());
}
