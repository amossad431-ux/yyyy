const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  production: env.NODE_ENV === 'production',
  appUrl: (env.APP_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, ''),
  trustProxy: Number(env.TRUST_PROXY || 0),
  // Node checks public certificates itself, and would read 'system' as a file name.
  databaseUrl: env.DATABASE_URL?.replace(/([?&])sslrootcert=system(&|$)/, (_m, a, b) => (b ? a : '')) || 'postgres://ssm:ssm@localhost:5432/ssm',
  encryptionKey: env.APP_ENCRYPTION_KEY || '',
  setupToken: env.SETUP_TOKEN || '',
  salla: {
    clientId: env.SALLA_CLIENT_ID || '',
    clientSecret: env.SALLA_CLIENT_SECRET || '',
    webhookSecret: env.SALLA_WEBHOOK_SECRET || '',
    merchantId: env.SALLA_MERCHANT_ID || '',
    apiUrl: env.SALLA_API_URL || 'https://api.salla.dev/admin/v2',
    accountsUrl: env.SALLA_ACCOUNTS_URL || 'https://accounts.salla.sa',
  },
  ai: { apiKey: env.ANTHROPIC_API_KEY || '', model: env.ANTHROPIC_MODEL || '' },
  smtp: {
    host: env.SMTP_HOST || '', port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER || '', pass: env.SMTP_PASS || '', from: env.SMTP_FROM || env.SMTP_USER || '',
  },
  telegramToken: env.TELEGRAM_BOT_TOKEN || '',
  slackWebhookUrl: env.SLACK_WEBHOOK_URL || '',
  backupDir: env.BACKUP_DIR || './backups',
  backupUploadUrl: env.BACKUP_UPLOAD_URL || '',
  backupKeepDays: Number(env.BACKUP_KEEP_DAYS || 14),
};

export const sallaConfigured = () => Boolean(config.salla.clientId && config.salla.clientSecret && config.encryptionKey);
export const aiConfigured = () => Boolean(config.ai.apiKey && config.ai.model);

export function assertConfig() {
  const problems = [];
  if (config.encryptionKey && !/^[0-9a-f]{64}$/i.test(config.encryptionKey)) problems.push('APP_ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)');
  if (config.production && !config.appUrl.startsWith('https://')) problems.push('APP_URL must start with https:// in production');
  if (problems.length) throw new Error(problems.join('; '));
}
