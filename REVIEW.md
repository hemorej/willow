# Review guide

Willow is a single-user journaling and self-care app holding highly sensitive data: Node and Express (CommonJS), PostgreSQL through `pg`, plain HTML, CSS and JavaScript in `public/`. Merging to `main` deploys to production with no test gate and there are no automated tests, so read behaviour changes carefully.

## Severity

Report **medium and above**. No nits.

| Severity | Meaning | Examples here |
|----------|---------|---------------|
| High | Security, privacy, data loss, broken deploy | A route reachable without a session or without CSRF protection; journal text or check-in results in a log; an encrypted column missing from key rotation; a migration that fails or destroys data on existing rows; a release missing a runtime file |
| Medium | User-visible wrong behaviour in realistic use | A double click saving two records; typed text lost after a failed save; a failed load shown as "no results"; a reminder firing on the wrong day; a retry that cannot succeed without a reload |

Put style, lint and comment or doc wording issues together in one short **Lower priority** note at the end, or leave it out. A doc that would lead someone to lose data or break a deploy is not wording: rate it by its effect.

## Reporting bar

- Name the input or sequence of events that triggers the issue and the wrong result, the impact, and a concrete fix.
- Say what you assumed if you could not verify something.
- Skip speculative refactors and code the change doesn't touch or affect.
- Finding nothing is a fine result.

## Repo rules

Security and privacy:

- Everything needs a session except login, logout and the public assets. Question any addition to `PUBLIC_PATHS`.
- `.js`, `.css`, `.png`, `.svg` and `.woff2` files in the static folder are served before the auth gate, so they must never hold private data.
- State-changing routes use `validateCsrf` (login is the exception). SQL is parameterised. User text reaches the DOM via `textContent` or is escaped.
- Only bare `<script>` tags are allowed by the Content-Security-Policy hashes; inline handlers such as `onclick=` are blocked.
- Never log journal text, answers, check-in results, meditation scripts, credentials, tokens or request and error objects.
- Journal text and data, follow-up answers, check-in severity, note and data, and CBT data are encrypted before every write with their `<table>.<column>.<row id>` location. New encrypted columns go in `lib/encrypt-rows.js`. Legacy plaintext must still read, and rotation must stay resumable.
- Push endpoints are checked against the allowed vendor hosts before they are stored.
- Only meditation type and duration are sent to the AI and voice services. Both cost money: keep the rate, length and retry limits.

Data correctness:

- `migrate.js` runs on every start and must be safe to re-run on existing data, including old column shapes.
- Journal dates are the user's local date from the client, not server time.
- A save retry reuses its `clientKey`; an older `clientRevision` must not overwrite a newer one.
- Check-in answers are keyed by question id and shown in shuffled order. The self-harm item stays last, and a non-zero answer shows the crisis note even if saving fails.
- Results from the two check-in instruments are never mixed or converted.
- Reminder schedulers run in process: check time zone and daylight saving handling.

Build and deploy:

- Requests go through `routes/`, `controllers/`, then `services/`; request-path SQL stays in services.
- A new `public/*.js` or `.css` file must be listed in `scripts/build.js`, or it is missing from `dist/`.
- A new top-level runtime file or folder must be added to the archive list in `.github/workflows/deploy.yml`.
- A new production setting goes in `infra/secrets.list`. The deploy fails if a listed key is missing or empty, so the secret must be set before merging. Only keys ending in `?` may be left unset.
- Use pnpm. Fonts are self-hosted.

Values duplicated by hand, which must change together:

- Gratitude prompts and tags: `public/gratitude.js`, `GRATITUDE_TAGS`, `REMINDER_MESSAGES`, `PROMPT_TAG_MAP` in `scripts/import-history.js`.
- Meditation types: `services/meditationPrompts.js`, `meditate.html`, `index.html`, `journal.html`. Durations: the meditation controller and `meditate.html`.
- Follow-up themes: `services/journalService.js` and `journal.html`.
- Check-in maximum score: `public/questions.js`, `services/assessmentService.js`, `README.md`.

## Documentation

A behaviour change updates the affected docs in the same pull request: `README.md`, `infra/README.md`, `.env.template`, `infra/env.example`, code comments and this file. Update the local `CLAUDE.md` too (it is not committed).

## Past incidents

Each of these was fixed. Check that a change doesn't bring one back.

- A dropped idle database connection crashed the process: check long-lived clients and emitters have error handlers.
- A stalled push service could block the next reminder: check outbound calls have timeouts.
- A failed save lost edits or a check-in, and a stale tab dated an entry wrongly: check failed saves keep the input on screen and dates are read when writing starts.
- Saves could be duplicated, lost or overwritten by a late retry: check the form locks while saving and `clientKey`/`clientRevision` still hold.
- An entry and its follow-up answer could be half saved: check related writes share a transaction.
- A double click dismissed a follow-up unread: check buttons that change meaning under the pointer.
- A malformed follow-up answer broke the whole journal log: check one bad row can't fail a list.
- A malformed answer blocked a corrected retry: check rejected input leaves the row retryable.
- The unsaved-answer warning was dropped before the answer was stored: check it lasts until the server confirms.
- Encrypted values could be copied between rows, and old row versions stayed on disk after re-encryption: check location binding and the purge step.
- Import scripts printed the database password: check scripts never print connection strings or secrets.
- CLI scripts ignored `.env` and could use another database or no encryption key: check new scripts load it first.
- Sessions were renewed indefinitely, survived a password change or kept a pre-login id, and private pages reappeared with Back: check session lifetime, regeneration, revocation and pages restored from cache.
- A stop request overtaking its start still ran paid generation, and bad audio was retried and billed again: check cancellation order and which failures retry.
- A leftover `dist/` or cached shell served stale assets: check caching headers and watch mode.
- The deploy failed when an optional or temporary setting was empty: check new optional keys in `infra/secrets.list` end in `?`.
- A double click saved a thought record twice: check every save button is disabled while its request is in flight.
- After signing in again, saving a thought record kept failing on a cached token, and reloading lost the answers: check a 401 or 403 clears the cached CSRF token.
- A failed check-in history load looked like an empty history: check the response status before reading the body.
