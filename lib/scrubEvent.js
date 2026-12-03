/**
 * Error messages can quote the data that caused them (database and JSON parse
 * errors do), so replace anything quoted, and any email address, before an event
 * leaves the server.
 * @param {object} event Sentry event @returns {object}
 */
function scrubEvent(event) {
  for (const exception of event.exception?.values ?? []) {
    if (!exception.value) continue;
    exception.value = exception.value
      .replace(/"[\s\S]*"|'[\s\S]*'/g, '[redacted]')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
  }
  delete event.request?.data;
  return event;
}

module.exports = { scrubEvent };
