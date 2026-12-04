/**
 * Trace spans keep timings and the shape of each request and query, nothing about
 * who made it or what it carried. Outbound URLs are cut to their origin: push
 * endpoints and heartbeat URLs hold a secret in the path.
 * @param {object} span Sentry streamed span @returns {object}
 */
function scrubSpan(span) {
  const attributes = span.attributes ?? {};
  for (const key of Object.keys(attributes)) {
    if (/^(client\.|user\.|user_agent\.|net\.peer\.ip|network\.peer\.address|http\.client_ip|db\.user$|db\.connection_string$)/.test(key)) {
      delete attributes[key];
    }
  }
  // A failed span's message is error text, which can quote the data that caused it.
  if (typeof attributes['sentry.status.message'] === 'string') {
    attributes['sentry.status.message'] = attributes['sentry.status.message']
      .replace(/"[\s\S]*"|'[\s\S]*'/g, '[redacted]')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
  }
  if (attributes['sentry.op'] === 'http.client') {
    const origin = originOf(attributes['url.full'] ?? attributes['http.url'] ?? attributes.url);
    for (const key of Object.keys(attributes)) {
      if (/^(url$|url\.|http\.url|http\.target|http\.query|http\.fragment)/.test(key)) delete attributes[key];
    }
    const method = attributes['http.request.method'] ?? 'HTTP';
    span.name = origin ? `${method} ${origin}` : method;
    if (origin) attributes['url.full'] = origin;
    if (attributes['sentry.segment.name'] && span.is_segment) attributes['sentry.segment.name'] = span.name;
  }
  // The app's queries are parameterised; this covers any literal written into one.
  for (const key of ['db.query.text', 'db.statement']) {
    if (typeof attributes[key] === 'string') attributes[key] = attributes[key].replace(/'(?:[^']|'')*'/g, '?');
  }
  if (attributes['sentry.op']?.startsWith('db')) span.name = span.name.replace(/'(?:[^']|'')*'/g, '?');
  return span;
}

/** @param {unknown} url @returns {string | undefined} */
function originOf(url) {
  try {
    return new URL(String(url)).origin;
  } catch {
    return undefined;
  }
}

module.exports = { scrubSpan };
