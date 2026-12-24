#!/usr/bin/env node
/**
 * Create or update the app user. Updating signs the user out everywhere.
 * Usage: DATABASE_URL=... node scripts/create-user.js
 */

require('dotenv').config({ quiet: true });
const readline = require('readline');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { initDb } = require('../migrate');

async function main() {
  await initDb();

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

  const username = (await ask('Username: ')).trim();
  const password = await ask('Password: ');
  rl.close();

  if (!username || !password) {
    console.error('Username and password are required.');
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  const { rows: [user] } = await pool.query(
    `INSERT INTO users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash
     RETURNING id`,
    [username, hash]
  );

  // The server creates the session table on first use, so it may not exist yet.
  const { rows: [table] } = await pool.query("SELECT to_regclass('session') IS NOT NULL AS found");
  if (table.found) await pool.query("DELETE FROM session WHERE sess->>'userId' = $1", [String(user.id)]);

  console.log(`User "${username}" created/updated.`);
  await pool.end();
}

main().catch((err) => { console.error(err); process.exit(1); });
