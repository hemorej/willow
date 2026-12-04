// Error reporting and tracing through the Sentry SDK (Better Stack accepts its
// protocol). Must be required before express/http/pg so the SDK can hook them.
// This app stores journal and mental-health check-in data, so only errors and
// request timings are sent: no logs, breadcrumbs, request context, query values
// or AI prompts and replies. No SENTRY_DSN means the SDK stays off.

const Sentry = require('@sentry/node');
const { scrubEvent } = require('./lib/scrubEvent');
const { scrubSpan } = require('./lib/scrubSpan');

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV,
    // Traces time each request, its database queries and outbound calls.
    tracesSampleRate: 1.0,
    // Don't add tracing headers to calls to other services.
    tracePropagationTargets: [],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      genAI: { inputs: false, outputs: false },
      stackFrameVariables: false
    },
    maxBreadcrumbs: 0,
    beforeSend: scrubEvent,
    beforeSendSpan: scrubSpan
  });
}
