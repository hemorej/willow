const { getLogger } = require('./logger');

const logger = getLogger('heartbeat');

/**
 * Tell the heartbeat monitor a scheduled job ran. No-op without a URL; a failed ping is
 * logged and never affects the job.
 * @param {string|undefined} url
 */
async function ping(url) {
  if (!url) return;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) logger.warn('heartbeat.ping_failed', { status: res.status });
  } catch (err) {
    logger.warn('heartbeat.ping_failed', { err: err.name });
  }
}

module.exports = { ping };
