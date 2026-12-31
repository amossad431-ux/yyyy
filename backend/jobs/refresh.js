import { refreshAlerts } from '../services/alerts.js';

let timer;
/** Recalculates alerts soon after stock or sales changed, once for a burst of events. */
export function queueRefresh(ms = 5000) {
  if (timer) return;
  timer = setTimeout(() => { timer = undefined; refreshAlerts().catch((err) => console.error('[alerts]', err.message)); }, ms);
  timer.unref();
}
