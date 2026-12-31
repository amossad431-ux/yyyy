// npm run create-admin -- "Name" owner@example.com   (the password is read from ADMIN_PASSWORD, or typed)
import { createInterface } from 'node:readline/promises';
import { one, pool } from './db.js';
import { hashPassword } from './lib/crypto.js';
import { migrate } from './migrate.js';

const [name, email] = process.argv.slice(2);
if (!name || !/^\S+@\S+\.\S+$/.test(email ?? '')) {
  console.error('Usage: npm run create-admin -- "Name" owner@example.com');
  process.exit(1);
}
let password = process.env.ADMIN_PASSWORD;
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question('Password (at least 10 characters): ');
  rl.close();
}
if (password.length < 10) { console.error('The password must have at least 10 characters.'); process.exit(1); }
await migrate();
const user = await one(`INSERT INTO users (name, email, password_hash, role) VALUES ($1, lower($2), $3, 'owner')
  ON CONFLICT (lower(email)) DO UPDATE SET password_hash = $3, role = 'owner', active = true RETURNING email`, [name, email, await hashPassword(password)]);
console.log(`Owner account ready: ${user.email}`);
await pool.end();
