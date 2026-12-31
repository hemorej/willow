// Web Push (VAPID) subscriptions and the once-a-day reminder that fans out to
// every stored subscription. Inert unless all three VAPID_* env vars are set
// (PUSH_ENABLED); callers still guard on PUSH_ENABLED before hitting these.

const { ping } = require('../lib/heartbeat');
const webpush = require('web-push');
const pool = require('../db');
const {
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_SUBJECT,
  PUSH_ENABLED,
  REMINDER_TIME,
  REMINDER_MATCH,
  CHECKIN_REMINDER_TIME,
  CHECKIN_REMINDER_MATCH,
  MEDITATION_ENABLED,
  MEDITATION_REMINDER_TIME,
  MEDITATION_REMINDER_MATCH
} = require('../config/env');
const { getLogger } = require('../lib/logger');

const logger = getLogger('push');

if (PUSH_ENABLED) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
} else {
  logger.warn('push.disabled', { reason: 'vapid_keys_missing' });
}

// Push subscription endpoints are URLs the server will POST to unattended,
// once a day, forever. Restrict them to the known browser push vendors so a
// hijacked/malformed subscription can't be used to make the server send
// arbitrary outbound requests (SSRF).
const ALLOWED_PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,          // Chrome, Edge, Android
  /(^|\.)updates\.push\.services\.mozilla\.com$/, // Firefox
  /(^|\.)push\.apple\.com$/               // Safari / iOS
];

/**
 * Validate a PushSubscription from the client before storing it: HTTPS endpoint
 * on a known browser-vendor host (SSRF guard, see ALLOWED_PUSH_HOSTS) and
 * base64url keys within sane length bounds.
 *
 * @param {any} sub
 * @returns {boolean}
 */
function isSafeSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string') return false;
  let url;
  try {
    url = new URL(sub.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (!ALLOWED_PUSH_HOSTS.some((re) => re.test(url.hostname))) return false;
  const keys = sub.keys || {};
  const B64URL = /^[A-Za-z0-9_-]+$/;
  if (typeof keys.p256dh !== 'string' || keys.p256dh.length > 200 || !B64URL.test(keys.p256dh)) return false;
  if (typeof keys.auth !== 'string' || keys.auth.length > 100 || !B64URL.test(keys.auth)) return false;
  return true;
}

/**
 * Upsert a (pre-validated) subscription, keyed by its endpoint URL.
 * @param {{endpoint: string, keys: {p256dh: string, auth: string}}} sub
 */
async function subscribe(sub) {
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES ($1, $2, $3)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [sub.endpoint, sub.keys.p256dh, sub.keys.auth]
  );
}

/**
 * Remove a subscription by endpoint (no-op if it isn't stored).
 * @param {string} endpoint
 */
async function unsubscribe(endpoint) {
  await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

// Reused from GRATITUDE_PROMPTS in public/gratitude.js (prompt text only) so
// the daily nudge reads like the rest of the app instead of generic copy.
// Kept in sync with public/gratitude.js, same as GRATITUDE_TAGS in journalService.
const REMINDER_MESSAGES = [
  'What did you savour today?',
  'What made you proud today?',
  'What are you looking forward to?',
  'What made you smile today?',
  'What made today a good day?',
  "What's something kind someone did for you today?",
  'Who are you thankful for today?',
  'What small comfort did you enjoy?',
  'What went better than expected?',
  'What in your day felt like a gift?',
  'What are you glad you have right now?',
  'What beauty did you notice today?'
];

// Fortnightly check-in nudge: a separate morning notification (see
// CHECKIN_REMINDER_TIME) sent on a Thursday when the last check-in is at least
// CHECKIN_MIN_GAP_DAYS old (or there is none). It runs alongside, not instead
// of, the evening gratitude prompt. Keying off the last check-in, not a fixed
// calendar parity, means taking one early or late shifts the schedule instead
// of double-nudging. 10 days (not 14) so a check-in taken a day or two after a
// Thursday still lands the next reminder two Thursdays later, not three.
const CHECKIN_WEEKDAY = 4; // Thursday (Date#getDay)
const CHECKIN_MIN_GAP_DAYS = 10;
const CHECKIN_MESSAGE = 'Time for your fortnightly check-in.';
const CHECKIN_URL = '/quiz.html';

/**
 * Whether today (server-local) is a Thursday with no recent check-in.
 * @param {Date} [now] @returns {Promise<boolean>}
 */
async function isCheckinDue(now = new Date()) {
  if (now.getDay() !== CHECKIN_WEEKDAY) return false;
  const { rows } = await pool.query(
    "SELECT MAX(taken_at) AS last FROM assessment_results WHERE instrument = 'phq9x'"
  );
  const last = rows[0] && rows[0].last;
  if (!last) return true;
  return now.getTime() - new Date(last).getTime() >= CHECKIN_MIN_GAP_DAYS * 24 * 60 * 60 * 1000;
}

// Meditation nudge: sent once MEDITATION_GAP_DAYS calendar days have passed
// since the last meditation, then every MEDITATION_REPEAT_DAYS until there is a
// new one. Nothing is sent to someone who has never meditated.
const MEDITATION_GAP_DAYS = 10;
const MEDITATION_REPEAT_DAYS = 5;
const MEDITATION_URL = '/meditate.html';
const MEDITATION_MESSAGES = [
  'A few quiet minutes are here whenever you like.',
  'Fancy a gentle pause today?',
  'Your breath is good company. Care to sit with it a while?',
  'No rush, no goal. Just a moment to settle.',
  'It might be a nice day to slow down for a bit.',
  'How about a little stillness, just for you?'
];

/**
 * Whether the last meditation, or the last nudge since it, is old enough. Post-meditation
 * notes count too, which covers sessions from before meditation_events existed.
 * @param {Date} [now] @returns {Promise<boolean>}
 */
async function isMeditationReminderDue(now = new Date()) {
  const { rows } = await pool.query(`
    SELECT
      GREATEST(
        (SELECT MAX(happened_at) FROM meditation_events WHERE kind = 'session'),
        (SELECT MAX(created_at) FROM journal_entries WHERE entry_type = 'meditation')
      ) AS meditated,
      (SELECT MAX(happened_at) FROM meditation_events WHERE kind = 'nudge') AS nudged
  `);
  const { meditated, nudged } = rows[0];
  if (!meditated) return false;
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const alreadyNudged = nudged && nudged > meditated;
  const since = alreadyNudged ? nudged : meditated;
  const gap = alreadyNudged ? MEDITATION_REPEAT_DAYS : MEDITATION_GAP_DAYS;
  // Rounded, as a day across a DST change isn't exactly 24h.
  return Math.round((day(now) - day(since)) / (24 * 60 * 60 * 1000)) >= gap;
}

/**
 * Send a payload to every stored subscription. Subscriptions the push service
 * reports as gone (404/410) are deleted; other failures are logged and
 * skipped. Never throws on a send failure.
 * @param {object} payload
 */
async function broadcast(payload) {
  const { rows } = await pool.query('SELECT id, endpoint, p256dh, auth FROM push_subscriptions');
  const body = JSON.stringify(payload);

  for (const row of rows) {
    const subscription = { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } };
    try {
      const result = await webpush.sendNotification(subscription, body, { timeout: 10000 });
      logger.info('push.sent', { subscriptionId: row.id, statusCode: result.statusCode });
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        // Subscription expired or was revoked on the client — stop targeting it.
        await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [row.id]);
        logger.info('push.subscription_removed', { subscriptionId: row.id, reason: 'stale' });
      } else {
        logger.error('push.send_failed', { subscriptionId: row.id, statusCode: err.statusCode, err: err.message });
      }
    }
  }
}

/** Send one randomly-chosen gratitude reminder to every stored subscription. */
async function sendDailyReminders() {
  const body = REMINDER_MESSAGES[Math.floor(Math.random() * REMINDER_MESSAGES.length)];
  await broadcast({ title: 'willow', body });
}

/**
 * Send the check-in nudge if one is due (or `force`d, for manual testing).
 * @param {{force?: boolean}} [opts]
 * @returns {Promise<boolean>} whether a reminder was sent
 */
async function sendCheckinReminder({ force = false } = {}) {
  if (!force && !(await isCheckinDue())) return false;
  logger.info('push.checkin_reminder', { forced: force });
  await broadcast({ title: 'willow', body: CHECKIN_MESSAGE, url: CHECKIN_URL });
  return true;
}

/**
 * Send the meditation nudge if one is due (or `force`d, for manual testing).
 * @param {{force?: boolean}} [opts]
 * @returns {Promise<boolean>} whether a reminder was sent
 */
async function sendMeditationReminder({ force = false } = {}) {
  if (!force && !(await isMeditationReminderDue())) return false;
  logger.info('push.meditation_reminder', { forced: force });
  const body = MEDITATION_MESSAGES[Math.floor(Math.random() * MEDITATION_MESSAGES.length)];
  await broadcast({ title: 'willow', body, url: MEDITATION_URL });
  // A forced test send mustn't push back the real schedule.
  if (!force) await pool.query("INSERT INTO meditation_events (kind) VALUES ('nudge')");
  return true;
}

/**
 * Milliseconds from now until the next server-local occurrence of hour:minute
 * (today if still ahead, otherwise tomorrow).
 * @param {number} hour @param {number} minute @returns {number}
 */
function msUntilNext(hour, minute) {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Run `job` every day at the given server-local time, self-rescheduling.
 * @param {string} name log label
 * @param {RegExpExecArray} match parsed "HH:MM"
 * @param {() => Promise<unknown>} job
 * @param {string} [heartbeatUrl] pinged after each run that doesn't throw
 */
function scheduleDaily(name, match, job, heartbeatUrl) {
  const hour = Number(match[1]);
  const minute = Number(match[2]);

  function scheduleNext() {
    // Recomputed on every firing (rather than a fixed 24h interval) so the
    // schedule self-corrects across DST changes and any clock drift.
    setTimeout(async () => {
      try {
        await job();
        await ping(heartbeatUrl);
      } catch (err) {
        logger.error('push.reminder_run_failed', { reminder: name, err: err.message });
      }
      scheduleNext();
    }, msUntilNext(hour, minute));
  }

  scheduleNext();
}

/**
 * Start the self-rescheduling reminder timers (called once at boot): the
 * evening gratitude prompt, the morning check-in check and the meditation check. No-op when push is
 * disabled; each timer is skipped if its time is malformed.
 */
function scheduleDailyReminder() {
  if (!PUSH_ENABLED) return;
  if (REMINDER_MATCH) {
    scheduleDaily('gratitude', REMINDER_MATCH, sendDailyReminders, process.env.REMINDER_HEARTBEAT_URL);
    logger.info('push.reminder_scheduled', { reminderTime: REMINDER_TIME });
  }
  if (CHECKIN_REMINDER_MATCH) {
    scheduleDaily('checkin', CHECKIN_REMINDER_MATCH, sendCheckinReminder, process.env.CHECKIN_HEARTBEAT_URL);
    logger.info('push.checkin_reminder_scheduled', { reminderTime: CHECKIN_REMINDER_TIME });
  }
  if (MEDITATION_ENABLED && MEDITATION_REMINDER_MATCH) {
    scheduleDaily('meditation', MEDITATION_REMINDER_MATCH, sendMeditationReminder, process.env.MEDITATION_HEARTBEAT_URL);
    logger.info('push.meditation_reminder_scheduled', { reminderTime: MEDITATION_REMINDER_TIME });
  }
}

module.exports = {
  PUSH_ENABLED,
  VAPID_PUBLIC_KEY,
  isSafeSubscription,
  subscribe,
  unsubscribe,
  sendDailyReminders,
  sendCheckinReminder,
  isCheckinDue,
  sendMeditationReminder,
  isMeditationReminderDue,
  scheduleDailyReminder
};
