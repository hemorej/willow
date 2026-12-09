// Central place that reads the environment. Requiring this module has side
// effects: it logs a warning for each missing/invalid setting and derives a
// few flags (STATIC_DIR, PUSH_ENABLED). Missing secrets fall back to safe
// dev defaults (an ephemeral SESSION_SECRET, push disabled) rather than throwing.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getLogger } = require('../lib/logger');

const logger = getLogger('config');

const PORT = process.env.PORT || 3000;
// Unset (local dev) listens on every interface; production sets 127.0.0.1 so only nginx can connect.
const HOST = process.env.HOST || undefined;

// Serve the built, content-hashed assets from dist/ when present (production),
// otherwise the raw sources in public/ (local dev with no build step).
const DIST_DIR = path.join(__dirname, '..', 'dist');
const STATIC_DIR = fs.existsSync(DIST_DIR) ? DIST_DIR : path.join(__dirname, '..', 'public');

// A generated secret works but invalidates every existing session on restart.
if (!process.env.SESSION_SECRET) {
  logger.warn('config.session_secret_missing');
}
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || '';
const PUSH_ENABLED = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT);

// Reminder fires once daily at this server-local time (24h "HH:MM").
// Set the standard TZ env var if the server isn't already in your timezone.
const REMINDER_TIME = process.env.REMINDER_TIME || '20:00';
const REMINDER_MATCH = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(REMINDER_TIME);
if (!REMINDER_MATCH) logger.warn('config.reminder_time_invalid', { reminderTime: REMINDER_TIME });

// The fortnightly check-in nudge (Thursdays, see services/pushService.js)
// fires separately, in the morning, at this server-local time.
const CHECKIN_REMINDER_TIME = process.env.CHECKIN_REMINDER_TIME || '09:00';
const CHECKIN_REMINDER_MATCH = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(CHECKIN_REMINDER_TIME);
if (!CHECKIN_REMINDER_MATCH) {
  logger.warn('config.checkin_reminder_time_invalid', { checkinReminderTime: CHECKIN_REMINDER_TIME });
}

// The nudge to meditate again (see services/pushService.js) is checked daily
// at this server-local time.
const MEDITATION_REMINDER_TIME = process.env.MEDITATION_REMINDER_TIME || '12:00';
const MEDITATION_REMINDER_MATCH = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(MEDITATION_REMINDER_TIME);
if (!MEDITATION_REMINDER_MATCH) {
  logger.warn('config.meditation_reminder_time_invalid', { meditationReminderTime: MEDITATION_REMINDER_TIME });
}

// Guided meditations need all three; without them the page says it isn't set up.
// ANTHROPIC_API_KEY is read by the Anthropic SDK itself.
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '';
const MEDITATION_ENABLED = Boolean(process.env.ANTHROPIC_API_KEY && ELEVENLABS_API_KEY && ELEVENLABS_VOICE_ID);
if (!MEDITATION_ENABLED) logger.warn('config.meditation_disabled');

// Wordless sounds: a folder holding sounds.json and the MP3s it lists. In
// production it lives outside the release directory so it survives deploys.
const SOUNDS_DIR = path.resolve(process.env.SOUNDS_DIR || path.join(__dirname, '..', 'sounds'));

module.exports = {
  SOUNDS_DIR,
  ELEVENLABS_API_KEY,
  ELEVENLABS_VOICE_ID,
  MEDITATION_ENABLED,
  HOST,
  PORT,
  STATIC_DIR,
  SESSION_SECRET,
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_SUBJECT,
  PUSH_ENABLED,
  REMINDER_TIME,
  REMINDER_MATCH,
  CHECKIN_REMINDER_TIME,
  CHECKIN_REMINDER_MATCH,
  MEDITATION_REMINDER_TIME,
  MEDITATION_REMINDER_MATCH
};
