import pg from 'pg';
import { config } from './config.js';

// numeric and bigint come back as strings by default; the values here fit safely in a JS number.
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1082, (v) => v); // date stays YYYY-MM-DD

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('error', (err) => console.error('[db] idle client error:', err.message));

export const query = (text, params) => pool.query(text, params);
export const rows = async (text, params) => (await pool.query(text, params)).rows;
export const one = async (text, params) => (await pool.query(text, params)).rows[0] ?? null;

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Runs fn only if no other process holds the named lock. Returns undefined when it is busy. */
export async function withLock(name, fn) {
  const client = await pool.connect();
  try {
    const { rows: [r] } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [name]);
    if (!r.ok) return undefined;
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [name]);
    }
  } finally {
    client.release();
  }
}
