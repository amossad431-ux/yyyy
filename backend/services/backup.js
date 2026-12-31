import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { config } from '../config.js';

/** Writes a compressed pg_dump and removes backups past the retention period. */
export async function backup() {
  await mkdir(config.backupDir, { recursive: true });
  const name = `ssm-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`;
  const file = join(config.backupDir, name), part = `${file}.part`;
  const u = new URL(config.databaseUrl);
  // The password goes through the environment so that it does not show in the process list.
  const child = spawn('pg_dump', ['--format=custom', '--no-owner', '-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), u.pathname.slice(1)],
    { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password), PGSSLMODE: u.searchParams.get('sslmode') ?? 'prefer' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const exit = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  try {
    const [code] = await Promise.all([exit, pipeline(child.stdout, createWriteStream(part, { mode: 0o600 }))]);
    if (code !== 0) throw new Error(stderr.trim() || `pg_dump exited with ${code}`);
    await rename(part, file);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
  const limit = Date.now() - config.backupKeepDays * 86400000;
  for (const f of await readdir(config.backupDir)) {
    if (/^ssm-.*\.dump$/.test(f) && f !== name && (await stat(join(config.backupDir, f))).mtimeMs < limit) await rm(join(config.backupDir, f));
  }
  return { file: name, bytes: (await stat(file)).size };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) console.log(await backup());
