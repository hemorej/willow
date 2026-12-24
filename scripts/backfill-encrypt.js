#!/usr/bin/env node
/**
 * Backfill: encrypts any journal entries, followup answers, check-in results
 * and CBT records still in plaintext (i.e. written before they were encrypted),
 * and re-encrypts those not yet bound to their row (see lib/journal-crypto.js).
 * Runs in one transaction, then purges the old row versions from disk. Safe to
 * re-run: values already bound are left untouched.
 *
 * Usage: DATABASE_URL=... JOURNAL_ENC_KEY=... node scripts/backfill-encrypt.js
 */

require('dotenv').config({ quiet: true });
const pool = require('../db');
const { initDb } = require('../migrate');
const journalCrypto = require('../lib/journal-crypto');
const { encryptRows, purgeOldRows } = require('../lib/encrypt-rows');

async function main() {
  if (!journalCrypto.ENCRYPTION_ENABLED) {
    console.error('JOURNAL_ENC_KEY is not set — nothing to encrypt with.');
    process.exit(1);
  }

  await initDb();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await encryptRows(client, journalCrypto.isBound);
    await client.query('COMMIT');
    await purgeOldRows(client);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
