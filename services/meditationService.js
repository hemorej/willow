// A meditation is one MP3 whose length is fixed by the chosen duration. It is
// held in memory only, filled with speech and silence as it is generated, and
// forgotten when stopped, replaced or expired. Nothing is stored.

const Sentry = require('@sentry/node');
const { EventEmitter } = require('events');
const { BYTES_PER_SECOND, silence } = require('../lib/mp3');
const { WORDS_PER_SECOND } = require('./meditationPrompts');
const { writeScript } = require('./meditationScript');
const { speak } = require('./meditationVoice');
const pool = require('../db');
const { getLogger } = require('../lib/logger');

const logger = getLogger('meditation');

const LEAD_SECONDS = 8; // silence available before the script exists
const MAX_WAIT_SECONDS = 90; // opening silence after which we give up
const MIN_PAUSE_SECONDS = 3;
const CLOSING_PAUSE_SECONDS = 4;
const LINGER_MS = 15 * 60 * 1000; // kept this long after the expected end, for resuming

const seconds = (s) => Math.round(s * BYTES_PER_SECOND);

let current = null; // single user: one session at a time
const cancelled = new Set(); // stopped ids, possibly before their POST arrived

/** Copy as much of `data` as fits and wake anyone waiting for it. */
function append(session, data) {
  session.filled += data.copy(session.audio, session.filled);
  session.events.emit('change');
}

/**
 * The closing segments voiced into one clip, with a short pause between each.
 * Each clip's previous text is known up front, so they are voiced in parallel.
 */
async function voiceClosing(closing, previousText, signal) {
  const clips = await Promise.all(closing.map((text, i) =>
    speak(text, { previousText: i ? closing[i - 1] : previousText, signal })));
  const pause = silence(seconds(CLOSING_PAUSE_SECONDS));
  return Buffer.concat(clips.flatMap((clip, i) => (i ? [pause, clip] : [clip])));
}

/**
 * Write the script, then voice it into the session's buffer. The closing is
 * voiced alongside the first segment, before the rest, so it can be placed to
 * end exactly at the end; the room before it is shared out as pauses,
 * recalculated after every segment.
 */
async function generate(session) {
  const { signal } = session.abort;
  // Keep the player fed with silence while Claude writes.
  const startedAt = Date.now();
  const waiting = setInterval(() => {
    const target = seconds(LEAD_SECONDS + (Date.now() - startedAt) / 1000);
    if (target > seconds(MAX_WAIT_SECONDS)) {
      clearInterval(waiting);
      fail(session, new Error('Timed out waiting for the first words'));
    } else if (target > session.filled) {
      append(session, silence(target - session.filled));
    }
  }, 1000);
  waiting.unref();

  try {
    const { segments, closing } = await writeScript(session.type, session.minutes, signal);

    // Voiced together: the first words wait for one round of TTS calls, not the closing in series.
    const [closingAudio, firstSpeech] = await Promise.all([
      voiceClosing(closing, segments.at(-1).text, signal),
      speak(segments[0].text, { signal })
    ]);
    // Two frames of slack, as silence is rounded up to whole frames.
    const bodyEnd = session.audio.length - closingAudio.length - 418;

    let wordsPerSecond = WORDS_PER_SECOND;
    let spokenWords = 0;
    let spokenSeconds = 0;
    let dropped = 0;
    const wordCount = (s) => s.text.split(/\s+/).length;
    const estimate = (list) => list.reduce((sum, s) => sum + seconds(wordCount(s) / wordsPerSecond), 0);
    let previousText = '';

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const required = segments.slice(i + 1).filter((s) => !s.optional);
      const needed = estimate([segment, ...required]) + required.length * seconds(MIN_PAUSE_SECONDS);
      if (segment.optional && session.filled + needed > bodyEnd) {
        dropped++;
        continue;
      }
      let speech;
      try {
        speech = i === 0 ? firstSpeech : await speak(segment.text, { previousText, signal });
      } catch (err) {
        // The practice can do without an optional segment, once it is under way.
        if (!segment.optional || session.state !== 'ready' || signal.aborted) throw err;
        logger.warn('meditation.segment_skipped', { type: session.type, err: err.message });
        dropped++;
        continue;
      }
      if (signal.aborted) return;
      clearInterval(waiting);
      if (session.filled + speech.length > bodyEnd) {
        dropped += segments.length - i;
        break;
      }
      append(session, speech);
      session.state = 'ready';
      previousText = segment.text;
      spokenWords += wordCount(segment);
      spokenSeconds += speech.length / BYTES_PER_SECOND;
      wordsPerSecond = spokenWords / spokenSeconds;

      // Share the quiet that remains between this and the later segments, by weight.
      const later = segments.slice(i + 1);
      const quiet = bodyEnd - session.filled - estimate(later);
      const weights = segment.pause + later.reduce((sum, s) => sum + s.pause, 0);
      const pause = Math.max(seconds(MIN_PAUSE_SECONDS), Math.floor((quiet * segment.pause) / weights));
      const room = bodyEnd - session.filled;
      if (room > 0) append(session, silence(Math.min(pause, room)));
    }
    clearInterval(waiting);

    if (session.filled < bodyEnd) append(session, silence(bodyEnd - session.filled));
    append(session, closingAudio);
    append(session, silence(session.audio.length - session.filled));
    session.state = 'ready';
    // Counts as a meditation for the reminder; a failure here mustn't spoil the session.
    pool.query("INSERT INTO meditation_events (kind) VALUES ('session')")
      .catch((err) => logger.error('meditation.record_failed', { err: err.message }));
    logger.info('meditation.generated', {
      type: session.type,
      minutes: session.minutes,
      tookMs: Date.now() - startedAt,
      dropped,
      wordsPerSecond: Number(wordsPerSecond.toFixed(2))
    });
  } catch (err) {
    if (!signal.aborted) fail(session, err);
  } finally {
    clearInterval(waiting);
  }
}

/** Stop generating and mark the session unplayable; its status stays readable. */
function fail(session, err) {
  logger.error('meditation.generation_failed', { type: session.type, minutes: session.minutes, err: err.message });
  Sentry.captureException(err);
  session.state = 'failed';
  session.abort.abort();
  session.events.emit('change');
}

/** Forget a session. With no `id`, whichever is current. */
function discard(id) {
  if (!current || (id && current.id !== id)) return;
  clearTimeout(current.expiry);
  current.state = 'gone';
  current.abort.abort();
  current.events.emit('change');
  current = null;
}

/** Stop a session for good, even one that hasn't been created yet. */
function cancel(id) {
  cancelled.add(id);
  if (cancelled.size > 100) cancelled.delete(cancelled.values().next().value);
  discard(id);
}

/** Start a new session, replacing any other, and generate it in the background. */
function create({ id, type, minutes }) {
  if (cancelled.has(id)) return null; // leave any newer session alone
  discard();
  const session = {
    id,
    type,
    minutes,
    state: 'preparing',
    audio: Buffer.alloc(seconds(minutes * 60)),
    filled: 0,
    abort: new AbortController(),
    events: new EventEmitter()
  };
  session.events.setMaxListeners(0);
  session.expiry = setTimeout(discard, minutes * 60 * 1000 + LINGER_MS, id);
  session.expiry.unref();
  current = session;
  append(session, silence(seconds(LEAD_SECONDS)));
  generate(session);
  return session;
}

function get(id) {
  return current && current.id === id ? current : null;
}

module.exports = { create, get, cancel };
