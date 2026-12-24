// Persistence for journal entries and their occasional reflective "followups".
// Entry text and followup answers are encrypted at rest via lib/journal-crypto
// (the flat `body` column and the JSONB `data` record both hold ciphertext);
// dates, `entry_type` and `type_tag` stay in the clear for querying.
//
// The table stores a type and its tag; the API and the `data` record express the
// same thing as `gratitude`, `gratitudeTag` and `meditationType`.

const crypto = require('crypto');
const pool = require('../db');
const journalCrypto = require('../lib/journal-crypto');
const { TYPES: MEDITATION_TYPES } = require('./meditationPrompts');
const { getLogger } = require('../lib/logger');

const logger = getLogger('journal');

const JOURNAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLIENT_KEY = /^[0-9a-f]{32}$/;

// Kept in sync with public/gratitude.js — used to validate that a saved
// gratitude tag actually corresponds to one of the rotating prompts.
const GRATITUDE_TAGS = new Set([
  'Something I savoured',
  "Something I'm proud of",
  "Something I'm looking forward to",
  'Something that made me smile',
  'What made today good',
  'A kindness I received',
  "Someone I'm thankful for",
  'A small comfort',
  'Something that went well',
  'Something that felt like a gift',
  "Something I'm glad to have",
  'Beauty I noticed'
]);

// ---------------------------------------------------------------------------
// Reflective followup prompts (self-compassion / ACT values)
// ---------------------------------------------------------------------------
//
// Shown occasionally on non-gratitude entries: never more than once a day,
// and forced on if a week has passed without one, otherwise a ~25% chance
// each time the compose view is saved. journal_followups logs every time
// the prompt is shown (regardless of whether it's answered) so eligibility
// can be computed from the last shown_date.

const FOLLOWUP_MIN_GAP_DAYS = 7;
const FOLLOWUP_CHANCE = 0.25;

const FOLLOWUP_QUESTIONS = {
  self_compassion: [
    'What do you need to hear right now?',
    'Where can you offer yourself a little softness today?',
    'What is preventing you from being compassionate to yourself?',
    'What helps you feel safe?',
    'What expectation of yourself can you let go of?',
    'If 🐶 could see you right now, what would he want you to remember?',
    'What story are you telling yourself about this moment?',
    'If you could observe your current pain from across the room, what would you notice about yourself?',
    'When you imagine the most accomplished "together" person you know, what struggles do you think they might have?',
    'What is something you judge harshly in yourself that you would not judge in someone else?',
    'What would the wiser, steadier part of you say to you today?',
  ]
};

// The ACT followup: three steps answered one after another, with one prompt
// picked at random from each.
const ACT_STEPS = [
  { // acceptance
    label: 'Make room',
    prompts: [
      'What do you notice when you look at this feeling with curiosity?',
      'If you gave this feeling a review, what would it say?',
      'As you breathe into this feeling, what changes?',
      'What have you been avoiding that you could make a little room for?',
      'If this feeling had a shape and a color, what would they be?'
    ]
  },
  { // cognitive defusion
    label: 'Step back',
    prompts: [
      'Say the thought out loud. How does it sound?',
      'What name would you give what you are feeling?',
      'What would you call the story your mind is telling?',
      'Is this a fact, or a thought your mind is offering? What tells you so?',
      'What would you say to thank your mind for this thought?',
      'Which passenger is speaking up, and what is its name?',
      'What is Radio Doom & Gloom broadcasting today?',
      'Picture your thoughts as leaves on a river. What drifts by?'
    ]
  },
  { // committed action
    label: 'Move toward',
    prompts: [
      'What is one small step you could take toward what matters to you?',
      'Which value can you reach for, even with this discomfort here?',
      'Which value felt most alive today, and how could you feed it?',
      'Which version of you would you like to be now, and what would they do?',
      'If this struggle were not in the way, what would you be doing?',
      'What stands between you and your values, and how could you make room for it?'
    ]
  }
];
const ACT_THEME = 'act_steps';

// Standalone reflective statements — shown the same way as the question
// followups (same eligibility/frequency logic), but as a plain acknowledgment
// with no answer captured, so they never appear in the journal-log footnotes.
const FOLLOWUP_STATEMENTS = [
  "I'm having the thought ... rather than being that thought",
  'Thoughts are just mental events, not facts',
  'You can observe feelings without being consumed by them',
  'Notice, name, normalize then soothe: offer yourself kindness',
  'You are here. You are okay. You do not have to escape this.'
];

const FOLLOWUP_THEMES = [...Object.keys(FOLLOWUP_QUESTIONS), ACT_THEME, 'statement'];

/** True if `date` is a "YYYY-MM-DD" string (format only, not calendar-validity). */
function isValidDate(date) {
  return typeof date === 'string' && JOURNAL_DATE.test(date);
}

const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

/** An ACT answer is one non-empty string per step; anything else is null. */
function toStepAnswers(value) {
  if (!Array.isArray(value) || value.length !== ACT_STEPS.length) return null;
  if (!value.every((a) => typeof a === 'string' && a.trim())) return null;
  return value.map((a) => a.trim());
}

/** Parse a JSON array, or null if `value` isn't one. */
function parseArray(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A joined followup row -> API fields. An ACT row holds its prompts as JSON in
 * `question` and its answers as (encrypted) JSON in `answer`. If either is
 * malformed, the answer is returned as plain text so one bad row can't break
 * the whole log.
 */
function fromFollowupColumns(theme, question, answer) {
  if (theme !== ACT_THEME) {
    return { followupTheme: theme, followupQuestion: question, followupAnswer: answer, followupSteps: null };
  }
  const steps = parseArray(question);
  const answers = parseArray(answer);
  if (!steps || !answers) {
    return { followupTheme: theme, followupQuestion: null, followupAnswer: answer, followupSteps: null };
  }
  return {
    followupTheme: theme,
    followupQuestion: null,
    followupAnswer: null,
    followupSteps: steps.map((step, i) => ({ ...step, answer: answers[i] }))
  };
}

/** API type fields -> `entry_type` / `type_tag` columns. */
function toTypeColumns({ gratitude, gratitudeTag, meditationType }) {
  if (gratitude) return { entryType: 'gratitude', typeTag: gratitudeTag };
  if (meditationType) return { entryType: 'meditation', typeTag: meditationType };
  return { entryType: 'log', typeTag: null };
}

/** `entry_type` / `type_tag` columns -> API type fields. */
function fromTypeColumns(entryType, typeTag) {
  return {
    gratitude: entryType === 'gratitude',
    gratitudeTag: entryType === 'gratitude' ? typeTag : null,
    meditationType: entryType === 'meditation' ? typeTag : null
  };
}

/**
 * Validate and persist a new journal entry, encrypting its text. If a
 * `followupId` is supplied, the matching (still-unanswered) followup row is
 * updated with the answer and linked to this entry. An answer whose shape
 * doesn't fit the followup's theme is dropped; the entry is still saved.
 *
 * Idempotent per `clientKey`: repeating a key never inserts another entry. It
 * updates the one first created, but only if `clientRevision` is newer than
 * what's stored; otherwise the stored entry is returned unchanged.
 *
 * @param {object} body {text, date, gratitude, gratitudeTag, meditationType, followupId, followupAnswer, clientKey, clientRevision}
 * @returns {Promise<{error: string} | {entry: object}>} `error` for validation failures.
 */
async function createEntry(body) {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const date = isValidDate(body.date) ? body.date : null;
  const gratitude = body.gratitude === true;
  const gratitudeTag = gratitude && typeof body.gratitudeTag === 'string' && GRATITUDE_TAGS.has(body.gratitudeTag)
    ? body.gratitudeTag
    : null;
  // A gratitude entry is never also a post-meditation note.
  const meditationType = !gratitude && typeof body.meditationType === 'string' && Object.hasOwn(MEDITATION_TYPES, body.meditationType)
    ? body.meditationType
    : null;
  const followupId = Number.isInteger(body.followupId) ? body.followupId : null;
  // A string for a single question, or an array with one answer per ACT step.
  const stepAnswers = toStepAnswers(body.followupAnswer);
  const followupAnswer = stepAnswers
    ? JSON.stringify(stepAnswers)
    : typeof body.followupAnswer === 'string' && body.followupAnswer.trim()
      ? body.followupAnswer.trim()
      : null;

  const clientKey = body.clientKey ?? null;
  const clientRevision = body.clientRevision ?? 0;

  if (!date) return { error: 'A valid date (YYYY-MM-DD) is required' };
  if (!text) return { error: 'Write something first' };
  if (clientKey !== null && !(typeof clientKey === 'string' && CLIENT_KEY.test(clientKey))) {
    return { error: 'Invalid clientKey' };
  }
  if (!Number.isInteger(clientRevision) || clientRevision < 0 || clientRevision > 2147483647) {
    return { error: 'Invalid clientRevision' };
  }

  const order = Date.now();
  const id = `journal-${order}-${crypto.randomBytes(4).toString('hex')}`;
  let record = { id, date, order, text, gratitude, gratitudeTag, meditationType };
  const { entryType, typeTag } = toTypeColumns(record);

  // One transaction, so a failed save never leaves the entry stored without
  // its followup answer.
  const client = await pool.connect();
  let rollbackError;
  try {
    await client.query('BEGIN');

    // The unique index makes this atomic, even if both requests are in flight.
    const { rowCount } = await client.query(
      `INSERT INTO journal_entries (id, entry_date, entry_order, body, entry_type, type_tag, data, client_key, client_revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (client_key) DO NOTHING`,
      [id, date, order, journalCrypto.encryptText(text, `journal_entries.body.${id}`), entryType, typeTag, journalCrypto.encryptJSON(record, `journal_entries.data.${id}`), clientKey, clientRevision]
    );

    // A repeat: keep the original id and order, and apply this attempt only if
    // it is newer than the stored one (a delayed request can arrive after a retry).
    if (!rowCount) {
      const { rows } = await client.query('SELECT id, entry_order FROM journal_entries WHERE client_key = $1', [clientKey]);
      record = { ...record, id: rows[0].id, order: Number(rows[0].entry_order) };
      const updated = await client.query(
        `UPDATE journal_entries
         SET entry_date = $1, body = $2, entry_type = $3, type_tag = $4, data = $5, client_revision = $6
         WHERE id = $7 AND client_revision < $6`,
        [date, journalCrypto.encryptText(record.text, `journal_entries.body.${record.id}`), entryType, typeTag, journalCrypto.encryptJSON(record, `journal_entries.data.${record.id}`), clientRevision, record.id]
      );
      if (!updated.rowCount) {
        const stored = await client.query('SELECT data FROM journal_entries WHERE id = $1', [record.id]);
        record = journalCrypto.decryptJSON(stored.rows[0].data, `journal_entries.data.${record.id}`);
      }
    }

    if (followupId !== null) {
      const { rows } = await client.query('SELECT theme FROM journal_followups WHERE id = $1', [followupId]);
      // Only a missing or null answer is a skip; an unusable one leaves the row
      // unlinked, so a corrected retry can still attach.
      const malformed = followupAnswer === null && body.followupAnswer != null;
      const fitsTheme = !malformed
        && (followupAnswer === null || (rows[0]?.theme === ACT_THEME) === Boolean(stepAnswers));
      if (fitsTheme) {
        await client.query(
          'UPDATE journal_followups SET entry_id = $1, answer = $2 WHERE id = $3 AND entry_id IS NULL',
          [record.id, journalCrypto.encryptText(followupAnswer, `journal_followups.answer.${followupId}`), followupId]
        );
      } else {
        logger.warn('journal.followup_answer_mismatched', { followupId });
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { rollbackError = e; });
    throw err;
  } finally {
    // A client that couldn't roll back is discarded rather than reused.
    client.release(rollbackError);
  }

  return { entry: record };
}

/** Decrypt a column for the log, or null if it can't be read, so one bad value can't hide every entry. */
function tryDecrypt(stored, location) {
  try {
    return journalCrypto.decryptText(stored, location);
  } catch (err) {
    logger.error('journal.decrypt_failed', { location, err: err.message });
    return null;
  }
}

/**
 * All entries that have text, newest-first, with any answered followup joined in and all
 * ciphertext fields decrypted for the client. An entry that can't be decrypted
 * has null text.
 *
 * @returns {Promise<Array<object>>}
 */
async function listEntries() {
  const { rows } = await pool.query(
    `SELECT je.id, je.entry_date, je.entry_order, je.body, je.entry_type, je.type_tag,
            jf.id AS followup_id, jf.theme AS followup_theme, jf.question AS followup_question, jf.answer AS followup_answer
     FROM journal_entries je
     LEFT JOIN journal_followups jf ON jf.entry_id = je.id AND jf.answer IS NOT NULL
     WHERE je.body IS NOT NULL
     ORDER BY je.entry_date DESC, je.entry_order DESC`
  );
  return rows.map((r) => ({
    id: r.id,
    date: r.entry_date.toISOString().slice(0, 10),
    order: Number(r.entry_order),
    text: tryDecrypt(r.body, `journal_entries.body.${r.id}`),
    ...fromTypeColumns(r.entry_type, r.type_tag),
    ...fromFollowupColumns(r.followup_theme || null, r.followup_question || null, tryDecrypt(r.followup_answer, `journal_followups.answer.${r.followup_id}`))
  }));
}

/**
 * Replace an entry's body text (re-encrypting both the `body` column and the
 * `text` field inside the JSONB record). Only the text is editable.
 *
 * @param {string} id
 * @param {string} text Already trimmed and non-empty (checked in the controller)
 * @returns {Promise<{notFound: true} | {text: string}>}
 */
async function updateEntry(id, text) {
  const { rows } = await pool.query('SELECT data FROM journal_entries WHERE id = $1', [id]);
  if (!rows.length) return { notFound: true };

  const data = { ...journalCrypto.decryptJSON(rows[0].data, `journal_entries.data.${id}`), text };
  await pool.query(
    'UPDATE journal_entries SET body = $1, data = $2 WHERE id = $3',
    [journalCrypto.encryptText(text, `journal_entries.body.${id}`), journalCrypto.encryptJSON(data, `journal_entries.data.${id}`), id]
  );
  return { text };
}

/**
 * Decide whether to show a reflective followup prompt for `date`, and if so,
 * pick one and log it in journal_followups (so it counts as "shown" even if
 * never answered). At most one per day; forced when {@link FOLLOWUP_MIN_GAP_DAYS}
 * have passed since the last one, otherwise a {@link FOLLOWUP_CHANCE} coin flip.
 *
 * @param {string} date "YYYY-MM-DD"
 * @returns {Promise<{error: string} | {show: false} | {show: true, id: number, theme: string, kind: 'question'|'statement', question: string} | {show: true, id: number, theme: string, kind: 'steps', steps: {label: string, prompt: string}[]}>}
 */
async function checkFollowup(date) {
  if (!isValidDate(date)) return { error: 'A valid date (YYYY-MM-DD) is required' };

  const { rows } = await pool.query(
    'SELECT shown_date::text AS shown_date FROM journal_followups ORDER BY shown_date DESC LIMIT 1'
  );
  const lastShown = rows[0]?.shown_date || null;

  if (lastShown === date) {
    return { show: false };
  }

  const daysSince = lastShown
    ? Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${lastShown}T00:00:00Z`)) / 86400000)
    : Infinity;

  const show = daysSince >= FOLLOWUP_MIN_GAP_DAYS || Math.random() < FOLLOWUP_CHANCE;
  if (!show) return { show: false };

  // Pick a theme, then what to show for it.
  const theme = pickRandom(FOLLOWUP_THEMES);
  let kind, question, steps;
  if (theme === ACT_THEME) {
    kind = 'steps';
    steps = ACT_STEPS.map(({ label, prompts }) => ({ label, prompt: pickRandom(prompts) }));
    question = JSON.stringify(steps);
  } else {
    kind = theme === 'statement' ? 'statement' : 'question';
    question = pickRandom(kind === 'statement' ? FOLLOWUP_STATEMENTS : FOLLOWUP_QUESTIONS[theme]);
  }

  const { rows: inserted } = await pool.query(
    'INSERT INTO journal_followups (shown_date, theme, question) VALUES ($1, $2, $3) RETURNING id',
    [date, theme, question]
  );

  const shown = { show: true, id: inserted[0].id, theme, kind };
  return steps ? { ...shown, steps } : { ...shown, question };
}

module.exports = {
  createEntry,
  listEntries,
  updateEntry,
  checkFollowup,
  JOURNAL_DATE,
  GRATITUDE_TAGS
};
