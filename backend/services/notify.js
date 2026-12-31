import nodemailer from 'nodemailer';
import { config } from '../config.js';

let mailer;
export const channels = () => ({ email: Boolean(config.smtp.host), telegram: Boolean(config.telegramToken), slack: Boolean(config.slackWebhookUrl) });

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** Sends to every enabled channel. Returns { channel: 'sent' | error text }; one channel failing does not stop the others. */
export async function notify(settings, { subject, text, attachments }) {
  const n = settings.notifications;
  const jobs = {};
  if (n.email_enabled && config.smtp.host && n.email_recipients) {
    mailer ??= nodemailer.createTransport({ host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined });
    jobs.email = mailer.sendMail({ from: config.smtp.from, to: n.email_recipients, subject, text, attachments });
  }
  if (n.telegram_enabled && config.telegramToken && n.telegram_chat_id) {
    jobs.telegram = post(`https://api.telegram.org/bot${config.telegramToken}/sendMessage`, { chat_id: n.telegram_chat_id, text: `${subject}\n\n${text}`.slice(0, 4000) });
  }
  if (n.slack_enabled && config.slackWebhookUrl) jobs.slack = post(config.slackWebhookUrl, { text: `*${subject}*\n${text}`.slice(0, 4000) });
  const names = Object.keys(jobs);
  const results = await Promise.allSettled(Object.values(jobs));
  const out = Object.fromEntries(names.map((name, i) => [name, results[i].status === 'fulfilled' ? 'sent' : String(results[i].reason?.message ?? 'error').replaceAll(config.telegramToken || '\0', '***')]));
  for (const [name, r] of Object.entries(out)) if (r !== 'sent') console.error(`[notify] ${name}: ${r}`);
  return out;
}
