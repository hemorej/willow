const noiseService = require('../services/noiseService');
const { SOUNDS_DIR } = require('../config/env');
const { getLogger } = require('../lib/logger');

const logger = getLogger('noise');

/** The playable sounds, or null after answering 503 because the list is unusable. */
async function load(req, res) {
  try {
    return await noiseService.list();
  } catch (err) {
    logger.warn('noise.manifest_unreadable', { requestId: req.id, reason: err.code || (err instanceof SyntaxError ? 'invalid_json' : err.message) });
    res.status(503).json({ ok: false, error: 'Sounds are not available' });
    return null;
  }
}

/** GET /api/noises */
async function list(req, res) {
  const sounds = await load(req, res);
  if (!sounds) return;
  res.json({
    ok: true,
    sounds: sounds.map(({ id, title, version }) => ({ id, title, url: `/api/noises/${id}/audio?v=${version}` }))
  });
}

/** GET /api/noises/:id/audio — the file, with Range support. */
async function audio(req, res) {
  const sounds = await load(req, res);
  if (!sounds) return;
  const sound = sounds.find((s) => s.id === req.params.id);
  if (!sound) return res.status(404).json({ ok: false, error: 'Not found' });

  const options = {
    root: SOUNDS_DIR,
    cacheControl: false,
    // Replaces the /api no-store so a looping player doesn't download the file
    // again; the ?v= in its URL changes when the file does.
    headers: { 'Cache-Control': 'private, max-age=86400' }
  };
  res.sendFile(sound.file, options, (err) => {
    if (!err || err.code === 'ECONNABORTED') return; // sent, or the listener left
    logger.warn('noise.send_failed', { requestId: req.id, id: sound.id, reason: err.code || err.name });
    if (!res.headersSent) res.status(404).json({ ok: false, error: 'Not found' });
    else res.destroy();
  });
}

module.exports = { list, audio };
