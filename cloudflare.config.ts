import { bindings, defineConfig, defineContainer, exports, triggers } from 'cf/config';
import * as entrypoint from './cloudflare/worker.js' with { type: 'cf-worker' };

const app = defineContainer({
  name: 'smart-stock-manager-app',
  schedulingPolicy: 'durable-object',
  observability: { enabled: true },
  // pg_dump works with servers up to its own version, and managed databases run newer versions than docker-compose.yml.
  images: { app: { dockerfile: './Dockerfile', buildVars: { POSTGRES_IMAGE: 'postgres:18-bookworm' } } },
});

// Secrets (DATABASE_URL, SALLA_*, ...) are added in the dashboard, so that the first deployment works without them.
export default defineConfig({
  worker: {
    name: 'smart-stock-manager',
    entrypoint,
    compatibilityDate: '2026-12-17',
    workersDev: true,
    previewUrls: false,
    observability: { enabled: true },
    env: { BACKUPS: bindings.r2({ name: 'smart-stock-manager-backups' }) },
    exports: { App: exports.durableObject({ storage: 'sqlite', container: app }) },
    // Starts the app again after a stop and keeps the background jobs running.
    triggers: [triggers.scheduled({ schedule: '* * * * *' })],
  },
  containers: [app],
});
