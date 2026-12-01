const meditationService = require('../services/meditationService');
const { TYPES } = require('../services/meditationPrompts');
const { MEDITATION_ENABLED } = require('../config/env');
const { getLogger } = require('../lib/logger');

const logger = getLogger('meditation');

const MINUTES = [5, 10, 15, 20, 25];
const ID = /^[a-f0-9]{32}$/;
const CHUNK = 64 * 1024;

/** POST /api/meditations — start generating `{ id, type, minutes }`. */
function start(req, res) {
  const { id, type, minutes } = req.body || {};
  if (typeof id !== 'string' || !ID.test(id) || !Object.hasOwn(TYPES, type) || !MINUTES.includes(minutes)) {
    return res.status(400).json({ ok: false, error: 'Invalid meditation request' });
  }
  if (!MEDITATION_ENABLED) {
    return res.status(503).json({ ok: false, error: 'Meditations are not set up on this server' });
  }
  if (!meditationService.create({ id, type, minutes })) {
    return res.status(409).json({ ok: false, error: 'Meditation was stopped' });
  }
  logger.info('meditation.started', { requestId: req.id, type, minutes });
  res.status(201).json({ ok: true });
}

/** GET /api/meditations/:id — `{ state: preparing | ready | failed }`, 404 once forgotten. */
function status(req, res) {
  const session = meditationService.get(req.params.id);
  if (!session) return res.status(404).json({ ok: false, error: 'Not found' });
  res.json({ ok: true, state: session.state });
}

/** DELETE /api/meditations/:id */
function stop(req, res) {
  meditationService.cancel(String(req.params.id));
  res.json({ ok: true });
}

/** Inclusive [start, end] for a single-range header, or null if unsatisfiable. */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

/** Resolve when `name` fires on `emitter`, or the response closes. */
function nextEvent(res, emitter, name) {
  return new Promise((resolve) => {
    const done = () => {
      emitter.off(name, done);
      res.off('close', done);
      resolve();
    };
    emitter.on(name, done);
    res.on('close', done);
  });
}

/** The session for `id`, allowing a few seconds for its POST to arrive. */
async function waitForSession(id, res) {
  for (let i = 0; i < 50 && !res.destroyed; i++) {
    const session = meditationService.get(id);
    if (session) return session;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

/**
 * GET /api/meditations/:id/audio — the MP3, with Range support. Bytes not yet
 * generated are sent as they arrive.
 */
async function audio(req, res) {
  const session = await waitForSession(req.params.id, res);
  if (!session || session.state === 'failed') return res.status(404).json({ ok: false, error: 'Not found' });

  const size = session.audio.length;
  const header = req.headers.range;
  const range = header ? parseRange(header, size) : [0, size - 1];
  if (!range) return res.status(416).set('Content-Range', `bytes */${size}`).end();
  const [first, last] = range;

  res.status(header ? 206 : 200).set({
    'Content-Type': 'audio/mpeg',
    'Content-Length': String(last - first + 1),
    'Accept-Ranges': 'bytes',
    'X-Accel-Buffering': 'no' // nginx must pass bytes through as they arrive
  });
  if (header) res.set('Content-Range', `bytes ${first}-${last}/${size}`);
  if (req.method === 'HEAD') return res.end();
  res.flushHeaders();

  const playable = () => session.state === 'preparing' || session.state === 'ready';
  let position = first;
  while (position <= last && !res.destroyed && playable()) {
    if (position >= session.filled) {
      await nextEvent(res, session.events, 'change');
      continue;
    }
    const chunk = session.audio.subarray(position, Math.min(session.filled, last + 1, position + CHUNK));
    position += chunk.length;
    if (!res.write(chunk) && !res.destroyed) await nextEvent(res, res, 'drain');
  }
  if (position > last) res.end();
  else res.destroy(); // cut short: the player sees an error rather than a silent end
}

module.exports = { start, status, stop, audio };
