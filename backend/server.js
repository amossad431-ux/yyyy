import { createApp } from './app.js';
import { assertConfig, config } from './config.js';
import { pool } from './db.js';
import { startJobs } from './jobs/scheduler.js';
import { migrate } from './migrate.js';
import { announceSetup } from './routes/auth.js';

assertConfig();
await migrate();
const server = createApp().listen(config.port, async () => {
  console.log(`Smart Stock Manager is running on ${config.appUrl} (port ${config.port})`);
  await announceSetup();
});
// Longer than the proxy in front keeps idle connections, so that a connection is never closed just as it is used again.
server.keepAliveTimeout = 180_000;
const stopJobs = startJobs();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    stopJobs();
    server.close(async () => { await pool.end(); process.exit(0); });
    setTimeout(() => process.exit(1), 15_000).unref();
  });
}
