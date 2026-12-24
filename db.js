// Shared pg connection pool. Every module requires this same instance, so the
// whole app runs on one pool. Defaults to a local `bdi2` database when
// DATABASE_URL is unset (local dev).
const { Pool } = require('pg');
const { getLogger } = require('./lib/logger');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://localhost/bdi2'
});

// Without a listener, a dropped idle connection would crash the process. The
// pool replaces the connection by itself.
pool.on('error', (err) => getLogger('db').error('db.idle_connection_lost', { err: err.message }));

module.exports = pool;
