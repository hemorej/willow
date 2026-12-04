// Error reporting through the Sentry SDK (Better Stack accepts its protocol).
// Must be required before express/http so the SDK can hook them. Deliberately
// minimal: this app stores journal and mental-health check-in data, so only error
// events are sent: no tracing, no logs, no breadcrumbs and no request context.
// No SENTRY_DSN means the SDK stays off.

const Sentry = require('@sentry/node');
const { scrubEvent } = require('./lib/scrubEvent');

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    tracesSampleRate: 0,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    maxBreadcrumbs: 0,
    beforeSend: scrubEvent
  });
}
