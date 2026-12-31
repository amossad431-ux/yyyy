import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pool, tx } from './db.js';

const dir = new URL('../database/migrations/', import.meta.url);

export async function migrate() {
  const done = await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('migrate'))");
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql') && !applied.has(f)).sort();
    for (const file of files) {
      await c.query(await readFile(new URL(file, dir), 'utf8'));
      await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    }
    return files;
  });
  if (done.length) console.log('[db] applied migrations:', done.join(', '));
  return done;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await migrate();
  await pool.end();
}
