// Schema bootstrap, run once at server start (see server.js `start()`).
// Idempotent: every statement is either IF NOT EXISTS or guarded by a check, so
// it doubles as the (forward-only) migration mechanism — add new DDL (and any
// data backfill it needs) here rather than maintaining separate migration files.

const pool = require('./db');

/** Create/upgrade all tables and indexes. Safe to call repeatedly. */
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- Renamed from bdi_results when PHQ-9+ replaced the BDI-II.
    DO $$ BEGIN
      IF to_regclass('bdi_results') IS NOT NULL AND to_regclass('assessment_results') IS NULL THEN
        ALTER TABLE bdi_results RENAME TO assessment_results;
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS assessment_results (
      id TEXT PRIMARY KEY,
      taken_at TIMESTAMPTZ NOT NULL,
      total_score INTEGER NOT NULL,
      severity TEXT,
      note TEXT,
      data JSONB NOT NULL
    );

    -- Existing rows are BDI-II; new check-ins are written as 'phq9x'.
    ALTER TABLE assessment_results ADD COLUMN IF NOT EXISTS instrument TEXT NOT NULL DEFAULT 'bdi2';

    -- Left NULL when encryption is on: the score then lives only inside data.
    ALTER TABLE assessment_results ALTER COLUMN total_score DROP NOT NULL;

    CREATE TABLE IF NOT EXISTS cbt_entries (
      id SERIAL PRIMARY KEY,
      filename TEXT UNIQUE NOT NULL,
      saved_at TIMESTAMPTZ NOT NULL,
      data JSONB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY,
      entry_date DATE NOT NULL,
      entry_order BIGINT NOT NULL,
      body TEXT,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS journal_entries_date_order_idx
      ON journal_entries (entry_date DESC, entry_order DESC);

    -- An entry is exactly one type. type_tag holds the gratitude prompt tag
    -- (NULL if unknown) or the meditation type; a 'log' entry has none.
    ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS entry_type TEXT NOT NULL DEFAULT 'log'
      CHECK (entry_type IN ('log', 'gratitude', 'meditation'));
    ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS type_tag TEXT;

    -- One-time backfill from the gratitude, gratitude_tag and meditation_type
    -- columns, which are then dropped. Skipped once they are gone. This whole
    -- query is one transaction, so a failure leaves the old columns in place.
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema()
                   AND table_name = 'journal_entries' AND column_name = 'gratitude') THEN
        -- Older databases may not have these two yet.
        ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS gratitude_tag TEXT;
        ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS meditation_type TEXT;

        UPDATE journal_entries SET
          entry_type = CASE WHEN gratitude THEN 'gratitude' ELSE 'meditation' END,
          type_tag = CASE WHEN gratitude THEN gratitude_tag ELSE meditation_type END
        WHERE gratitude OR meditation_type IS NOT NULL;

        ALTER TABLE journal_entries
          DROP COLUMN gratitude, DROP COLUMN gratitude_tag, DROP COLUMN meditation_type;
      END IF;
    END $$;

    -- A log entry has no tag; a meditation note always has one.
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint
                     WHERE conname = 'journal_entries_type_tag_check'
                       AND conrelid = 'journal_entries'::regclass) THEN
        ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_type_tag_check CHECK (
          (entry_type <> 'log' OR type_tag IS NULL) AND
          (entry_type <> 'meditation' OR type_tag IS NOT NULL)
        );
      END IF;
    END $$;

    -- Drop the retired mood feature's column, and its key in plaintext records.
    -- Encrypted records can't be edited in SQL; any old value there is unused.
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema()
                   AND table_name = 'journal_entries' AND column_name = 'mood') THEN
        UPDATE journal_entries SET data = data - 'mood' WHERE data ? 'mood';
        ALTER TABLE journal_entries DROP COLUMN mood;
      END IF;
    END $$;

    -- Idempotency key from the compose form, so a retried save can't insert twice.
    ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS client_key TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_client_key_idx
      ON journal_entries (client_key);
    -- Save attempt number, so a delayed older attempt can't overwrite a newer one.
    ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS client_revision INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS journal_followups (
      id SERIAL PRIMARY KEY,
      shown_date DATE NOT NULL,
      theme TEXT NOT NULL,
      question TEXT NOT NULL,
      answer TEXT,
      entry_id TEXT REFERENCES journal_entries(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      endpoint TEXT UNIQUE NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- When guided meditations were prepared ('session') and when the nudge to
    -- take another was sent ('nudge'). Times only, for the push reminder.
    CREATE TABLE IF NOT EXISTS meditation_events (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('session', 'nudge')),
      happened_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

module.exports = { initDb };
