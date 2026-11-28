// THROWAWAY: iPhone streaming test for guided meditations (docs/meditation-plan.md,
// phase 1). Delete this folder, public/meditation-test.html and the mount in
// routes/index.js once the test is done.
//
// Serves one fixed-length MP3 (speech clips in silence) that only becomes
// available gradually, as a real generation would. No paid APIs.

const express = require('express');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { validateCsrf } = require('../middleware/csrf');
const { getLogger } = require('../lib/logger');

const logger = getLogger('meditation');
const router = express.Router();

// 44.1kHz mono 64kbps CBR.
const BYTES_PER_SECOND = 8000;
const LEAD_SECONDS = 15; // opening silence, available at once
const SCRIPT_DELAY_MS = 10 * 1000; // pretend wait for the script
const LINGER_MS = 15 * 60 * 1000;
const CHUNK = 64 * 1024;
const MINUTES = [3, 25];
const RATES = [1.1, 4]; // generation speed, as a multiple of real time
const ID = /^[a-f0-9]{32}$/;

let current = null; // one session at a time

/** `bytes` (rounded up to whole frames) of silent MPEG-1 Layer III frames. */
function silence(bytes) {
  const frames = [];
  let length = 0;
  let remainder = 0;
  while (length < bytes) {
    // A frame averages 144 * 64000 / 44100 = 208.98 bytes; padding makes up the fraction.
    remainder += (144 * 64000) % 44100;
    const padded = remainder >= 44100 ? 1 : 0;
    if (padded) remainder -= 44100;
    const frame = Buffer.alloc(208 + padded); // all-zero side info and data decode as silence
    frame.set([0xff, 0xfb, 0x50 | (padded << 1), 0xc4]);
    frames.push(frame);
    length += frame.length;
  }
  return Buffer.concat(frames);
}

function clip(name) {
  return fs.readFileSync(path.join(__dirname, 'clips', `${name}.mp3`));
}

/** The whole file: "Minute N" spoken at exactly N:00, with one long silent gap. */
function compose(minutes) {
  const total = minutes * 60 * BYTES_PER_SECOND;
  const cues = [{ at: 5, name: 'start' }];
  for (let m = 1; m < minutes; m++) {
    if (m >= 10 && m <= 12) continue; // about four minutes with no speech
    cues.push({ at: m * 60, name: `minute-${m}` });
  }
  cues.push({ at: minutes * 60 - 8, name: 'end' });

  const parts = [];
  let length = 0;
  const add = (part) => { parts.push(part); length += part.length; };
  for (const cue of cues) {
    const gap = cue.at * BYTES_PER_SECOND - length;
    if (gap > 0) add(silence(gap));
    add(clip(cue.name));
  }
  if (length < total) add(silence(total - length));
  return Buffer.concat(parts).subarray(0, total);
}

function discard() {
  if (!current) return;
  clearInterval(current.ticker);
  clearTimeout(current.expiry);
  current.dead = true;
  current.events.emit('change');
  current = null;
}

function create(id, minutes, rate) {
  discard();
  const audio = compose(minutes);
  const session = { id, audio, filled: LEAD_SECONDS * BYTES_PER_SECOND, dead: false, events: new EventEmitter() };
  session.events.setMaxListeners(0);
  const startedAt = Date.now();
  session.ticker = setInterval(() => {
    const generating = Math.max(0, Date.now() - startedAt - SCRIPT_DELAY_MS) / 1000;
    session.filled = Math.min(audio.length, Math.floor((LEAD_SECONDS + generating * rate) * BYTES_PER_SECOND));
    if (session.filled === audio.length) clearInterval(session.ticker);
    session.events.emit('change');
  }, 500);
  session.expiry = setTimeout(discard, minutes * 60 * 1000 + LINGER_MS);
  session.ticker.unref();
  session.expiry.unref();
  current = session;
}

/** Resolve when any of `names` fires on `emitter`, or the response closes. */
function nextEvent(res, emitter, ...names) {
  return new Promise((resolve) => {
    const done = () => {
      for (const name of names) emitter.off(name, done);
      res.off('close', done);
      resolve();
    };
    for (const name of names) emitter.on(name, done);
    res.on('close', done);
  });
}

/** The session for `id`, allowing a few seconds for the POST to arrive. */
async function waitForSession(id, res) {
  for (let i = 0; i < 50 && !res.destroyed; i++) {
    if (current && current.id === id) return current;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}

/** Inclusive [start, end] for a single-range header, or null if unsatisfiable. */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? [start, end] : null;
}

router.post('/api/meditation-test', validateCsrf, (req, res) => {
  const { id, minutes, rate } = req.body || {};
  if (typeof id !== 'string' || !ID.test(id) || !MINUTES.includes(minutes) || !RATES.includes(rate)) {
    return res.status(400).json({ error: 'Invalid request' });
  }
  create(id, minutes, rate);
  logger.info('meditation.test_started', { requestId: req.id, minutes, rate });
  res.status(201).json({ ok: true });
});

router.get('/api/meditation-test/:id/audio', async (req, res) => {
  const session = await waitForSession(req.params.id, res);
  if (!session) return res.status(404).json({ error: 'No such session' });

  const size = session.audio.length;
  const header = req.headers.range;
  const range = header ? parseRange(header, size) : [0, size - 1];
  if (!range) return res.status(416).set('Content-Range', `bytes */${size}`).end();
  const [start, end] = range;

  res.status(header ? 206 : 200).set({
    'Content-Type': 'audio/mpeg',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'X-Accel-Buffering': 'no' // nginx must pass bytes through as they arrive
  });
  if (header) res.set('Content-Range', `bytes ${start}-${end}/${size}`);
  if (req.method === 'HEAD') return res.end();
  res.flushHeaders();

  logger.info('meditation.range', { requestId: req.id, range: header || 'none', filled: session.filled });
  let position = start;
  while (position <= end && !res.destroyed && !session.dead) {
    if (position >= session.filled) {
      await nextEvent(res, session.events, 'change');
      continue;
    }
    const chunk = session.audio.subarray(position, Math.min(session.filled, end + 1, position + CHUNK));
    position += chunk.length;
    if (!res.write(chunk) && !res.destroyed) await nextEvent(res, res, 'drain');
  }
  logger.info('meditation.range_closed', { requestId: req.id, start, sent: position - start, complete: position > end });
  if (position > end) res.end();
  else res.destroy();
});

router.delete('/api/meditation-test/:id', validateCsrf, (req, res) => {
  if (current && current.id === req.params.id) discard();
  res.json({ ok: true });
});

module.exports = router;
