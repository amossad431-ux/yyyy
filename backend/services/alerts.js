import { rows, tx } from '../db.js';
import { evaluateAlert, priorityRank } from '../engine/alerts.js';
import { getDataset } from '../engine/dataset.js';
import { restockItem } from '../engine/restock.js';
import { T, reason } from '../../public/assets/js/i18n.js';
import { notify } from './notify.js';
import { config } from '../config.js';

/** Opens, updates and resolves alerts from the current numbers, then notifies about new or raised ones. */
export async function refreshAlerts() {
  const data = await getDataset();
  if (!data.source.has_products) return { open: 0 };
  const now = new Map(data.items.map(evaluateAlert).filter(Boolean).map((a) => [a.item_id, a]));
  const fresh = await tx(async (c) => {
    const active = (await c.query("SELECT * FROM alerts WHERE status <> 'resolved' FOR UPDATE")).rows;
    const seen = new Set();
    for (const old of active) {
      const a = now.get(old.item_id);
      seen.add(old.item_id);
      if (!a) await c.query("UPDATE alerts SET status = 'resolved', resolved_at = now(), updated_at = now() WHERE id = $1", [old.id]);
      else {
        const raised = priorityRank(a.priority) > priorityRank(old.priority);
        await c.query(`UPDATE alerts SET priority = $2, triggers = $3, data = $4, updated_at = now(), status = CASE WHEN $5 THEN 'open' ELSE status END WHERE id = $1`,
          [old.id, a.priority, JSON.stringify(a.triggers), JSON.stringify(snapshot(data.byId.get(a.item_id), data)), raised]);
      }
    }
    for (const a of now.values()) {
      if (!seen.has(a.item_id)) await c.query('INSERT INTO alerts (item_id, priority, triggers, data) VALUES ($1,$2,$3,$4)', [a.item_id, a.priority, JSON.stringify(a.triggers), JSON.stringify(snapshot(data.byId.get(a.item_id), data))]);
    }
    return (await c.query("SELECT * FROM alerts WHERE status = 'open' AND notified_priority IS DISTINCT FROM priority")).rows;
  });

  const { settings } = data;
  const send = fresh.filter((a) => priorityRank(a.priority) >= priorityRank(settings.notifications.min_priority) && priorityRank(a.priority) > priorityRank(a.notified_priority))
    .sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority));
  if (send.length) {
    const lang = settings.general.default_language;
    const text = send.slice(0, 30).map((a) => {
      const m = data.byId.get(a.item_id);
      return `[${T(lang, `prio.${a.priority}`)}] ${[m.name, m.variant, m.sku].filter(Boolean).join(' · ')}\n${a.triggers.map((t) => reason(lang, t)).join(' ')}`;
    }).join('\n\n') + (send.length > 30 ? `\n\n+${send.length - 30}` : '') + `\n\n${config.appUrl}/alerts.html`;
    const result = await notify(settings, { subject: T(lang, 'mail.alerts', { n: send.length }), text });
    // Mark as notified once a channel delivered it, so that a failed send is tried again next time.
    if (Object.values(result).includes('sent')) await rows('UPDATE alerts SET notified_priority = priority WHERE id = ANY($1)', [send.map((a) => a.id)]);
  }
  return { open: now.size, sent: send.length };
}

const snapshot = (m, data) => ({
  available: m.available, reserved: m.reserved, on_hand: m.on_hand, incoming: m.incoming, ads: m.ads, stockout_date: m.stockout_date, days_left: m.days_left, reorder_point: m.reorder_point,
  quantity: restockItem(m, 30, data.settings.restock, data.today).quantity, cls: m.cls,
});
