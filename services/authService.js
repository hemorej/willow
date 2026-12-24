const bcrypt = require('bcryptjs');
const pool = require('../db');

// Compared against when the user doesn't exist, so both failures take as long.
// Same cost as scripts/create-user.js; the password was random and discarded.
const DUMMY_HASH = '$2b$12$N0exJQzTD8ZoxzZvvBaPeujEsJ6Tf/kZdDBL0yzu7JexoGPb0unTW';

/**
 * Verify a username/password pair against the `users` table.
 *
 * @param {string} username
 * @param {string} password
 * @returns {Promise<number|null>} The user id on success, or null if the user
 *   doesn't exist or the password doesn't match (both cases are indistinguishable
 *   to the caller, by design).
 */
async function verifyCredentials(username, password) {
  const { rows } = await pool.query(
    'SELECT id, password_hash FROM users WHERE username = $1',
    [String(username).trim()]
  );
  const ok = await bcrypt.compare(String(password), rows[0]?.password_hash ?? DUMMY_HASH);
  return ok && rows.length ? rows[0].id : null;
}

module.exports = { verifyCredentials };
