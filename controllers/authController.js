const Sentry = require('@sentry/node');
const authService = require('../services/authService');
const { ensureCsrfToken } = require('../middleware/csrf');
const { getLogger } = require('../lib/logger');

const logger = getLogger('auth');

/**
 * POST /api/login — form post. On success regenerates the session, sets `req.session.userId`, seeds a
 * CSRF token, and redirects to the sanitised `next` param (or `/`). Every
 * failure path redirects to `/login?error=1` with no detail.
 */
async function login(req, res) {
  const { username, password, next: nextPath } = req.body;
  if (!username || !password) return res.redirect('/login?error=1');
  try {
    const userId = await authService.verifyCredentials(username, password);
    if (!userId) {
      logger.warn('auth.login_failed', { requestId: req.id });
      return res.redirect('/login?error=1');
    }
    // A fresh session id, so one issued before login can't be reused (fixation).
    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.userId = userId;
    ensureCsrfToken(req); // pre-generate token so it's ready for post-login XHR
    logger.info('auth.login_succeeded', { requestId: req.id, userId });
    // (?!\/) negative lookahead blocks protocol-relative URLs like //evil.com
    const safe = /^\/(?!\/)[a-zA-Z0-9_\-./?=&]*$/.test(nextPath) ? nextPath : '/';
    res.redirect(safe);
  } catch (err) {
    logger.error('auth.login_error', { requestId: req.id, err: err.message });
    Sentry.captureException(err);
    res.redirect('/login?error=1');
  }
}

/** GET /api/logout — destroys the session and redirects to `/login`. */
function logout(req, res) {
  req.session.destroy(() => res.redirect('/login'));
}

/** GET /api/csrf-token — returns `{ csrfToken }` for the SPA to send back in the `x-csrf-token` header. */
function csrfToken(req, res) {
  res.json({ csrfToken: ensureCsrfToken(req) });
}

module.exports = { login, logout, csrfToken };
