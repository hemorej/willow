// App entry point. Middleware order matters and is: security headers → body
// parsers → request log → session → rate limit → auth gate → static files → API routes. `start()`
// runs the schema bootstrap and arms the daily push reminder before listening.

require('dotenv').config({ quiet: true });
require('./instrument'); // error reporting; must load before express
const Sentry = require('@sentry/node');

const express = require('express');
const path = require('path');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const pool = require('./db');
const { initDb } = require('./migrate');
const { HOST, PORT, STATIC_DIR, SESSION_SECRET } = require('./config/env');
const { globalLimiter } = require('./middleware/rateLimit');
const { requireAuth } = require('./middleware/auth');
const { requestLog } = require('./middleware/requestLog');
const { securityHeaders, noStore } = require('./middleware/securityHeaders');
const routes = require('./routes');
const { scheduleDailyReminder } = require('./services/pushService');
const { getLogger } = require('./lib/logger');

const logger = getLogger('server');
const app = express();

app.disable('x-powered-by');

// Trust the nginx reverse proxy so rate limiting uses the real client IP.
app.set('trust proxy', 1);

// First, so redirects, 401s and rate-limit responses carry these too.
app.use(securityHeaders);
app.use('/api', noStore);

app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(requestLog);

// lgtm[js/missing-token-validation] -- CSRF is handled by validateCsrf on all mutation routes; sameSite:strict provides browser-level protection
app.use(session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict', // primary CSRF defense: blocks cookie on cross-site requests
    maxAge: 30 * 24 * 60 * 60 * 1000
  }
}));

app.use(globalLimiter);
app.use(requireAuth);
app.use(express.static(STATIC_DIR, {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    // HTML, the service worker, and the manifest are unhashed shell files —
    // an iOS home-screen webclip has no reload affordance and will otherwise
    // sit on a stale cached copy indefinitely, pointing at old hashed assets.
    if (filePath.endsWith('.html') || filePath.endsWith('sw.js') || filePath.endsWith('manifest.json')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));
app.get('/login', (_req, res) => res.sendFile(path.join(STATIC_DIR, 'login.html')));

app.use(routes);

// After all routes; reports unhandled errors, then falls through to Express's default handler.
Sentry.setupExpressErrorHandler(app);

/** Bootstrap schema, arm the reminder scheduler, then start listening. */
async function start() {
  await initDb();
  scheduleDailyReminder();
  app.listen(PORT, HOST, () => {
    logger.info('server.start', { port: PORT, host: HOST });
  });
}

start().catch(async (err) => {
  logger.error('server.start_failed', { err: err.message });
  Sentry.captureException(err);
  // Send the event before the process goes; resolves at once when the SDK is off.
  await Sentry.flush(2000);
  process.exit(1);
});
