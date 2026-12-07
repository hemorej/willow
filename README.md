# Willow

A small, private journaling app with two secondary self-care tools:

- **Journal** — a daily free-writing entry, with a reverse-chronological log of past entries.
- **Check-in** — a PHQ-9-based depression self-check (plus four extra items), with the old BDI-II history kept as an archive.
- **CBT Thought Record** — a guided 14-step cognitive-behavioral therapy exercise.

Data is stored in a PostgreSQL database. Access is protected by a login form.

Journal entries, check-ins and CBT records are encrypted at rest (AES-256-GCM) when `JOURNAL_ENC_KEY` is set; run `pnpm run backfill-encrypt` once to encrypt existing rows. An optional daily Web Push reminder can nudge you to write, and a Thursday-morning reminder prompts a fortnightly check-in when you haven't done one in 10+ days.

## Stack

- Node.js + Express, serving plain HTML/CSS/JS (no client framework, no bundler in dev)
- PostgreSQL with JSONB document store (no ORM)
- Session auth via `express-session` + `connect-pg-simple`
- `routes/` → `controllers/` → `services/` layering; cross-cutting concerns in `middleware/` and `lib/`
- Structured logging via `tslog`; optional Web Push via `web-push`

## Prerequisites

- Node.js 18 or newer
- [pnpm](https://pnpm.io/) (`npm install -g pnpm`)
- PostgreSQL 14 or newer

## First-time setup

```bash
# 1. Install dependencies
pnpm install

# 2. Create the database
createdb willow

# 3. Copy and fill in the env template
cp .env.template .env
# Edit .env — set DATABASE_URL and SESSION_SECRET at minimum

# 4. Create your login account (tables are created automatically on first run)
DATABASE_URL=postgres://localhost/willow pnpm run create-user

# 5. (Optional) Import any existing JSON result files
DATABASE_URL=postgres://localhost/willow pnpm run import

# 6. Start
pnpm start
```

Then open <http://localhost:3000>.

### Generating a SESSION_SECRET

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Yes (prod) | Cookie signing secret. Random ephemeral value used if unset (sessions lost on restart). |
| `NODE_ENV` | No | Set to `production` to enable secure (HTTPS-only) session cookies |
| `PORT` | No | HTTP port (default: 3000) |
| `SENTRY_DSN` | No | Enables error reporting and request tracing (timings only; no request context, query values or AI content). Unset ⇒ off |
| `REMINDER_HEARTBEAT_URL`, `CHECKIN_HEARTBEAT_URL` | No | Pinged after each daily run of the gratitude reminder and the check-in check (both run daily, so set a 1-day heartbeat period). Only when push is enabled |
| `LOG_LEVEL` | No | Minimum app log level (`silly`…`fatal`, default `info`) |
| `JOURNAL_ENC_KEY` | No | 32-byte AES-256-GCM key, hex-encoded (64 hex chars). If unset, journal entries, check-ins and CBT records are stored in plaintext. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `JOURNAL_ENC_KEY_VERSION` | No | Integer version tag for `JOURNAL_ENC_KEY` (default `1`). Bump when rotating to a new key. |
| `JOURNAL_ENC_KEY_PREV` / `JOURNAL_ENC_KEY_PREV_VERSION` | No | Previous key/version, kept only during a rotation so old rows stay readable until `pnpm run rotate-key` has rewrapped them. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | No | Web Push VAPID keypair + `mailto:` contact. All three required to enable the daily push reminder. Generate with `npx web-push generate-vapid-keys`. |
| `ANTHROPIC_API_KEY` / `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` | No | All three enable guided meditations (script by Claude, voice by ElevenLabs; both are paid APIs). |
| `SOUNDS_DIR` | No | Folder holding `sounds.json` and the MP3s for wordless playback (default `./sounds`). See [Wordless sounds](#wordless-sounds). |
| `REMINDER_TIME` | No | `HH:MM` (24h, server-local) for the daily push reminder. Default `20:00`. Set `TZ` to pin the server timezone. |
| `CHECKIN_REMINDER_TIME` | No | `HH:MM` (24h, server-local) for the Thursday fortnightly check-in nudge. Default `09:00`. |
| `MEDITATION_REMINDER_TIME` | No | `HH:MM` (24h, server-local) for the meditation nudge, sent after 10 days without a meditation. Default `12:00`. |
| `MEDITATION_HEARTBEAT_URL` | No | Pinged after each daily run of the meditation check. Only when push and meditations are enabled |

## Development

```bash
pnpm start    # runs server.js directly, serving from public/
pnpm build    # minify JS/CSS to dist/ for production
```

The server serves `dist/` if it exists, otherwise falls back to `public/` directly.

## How it works

- All routes require an authenticated session. Unauthenticated page requests are redirected to `/login`; `/api/*` requests get a 401.
- Request handling is layered: `routes/` (paths + per-route middleware) → `controllers/` (validate request, shape response) → `services/` (business logic + SQL). See `CLAUDE.md` for the full map.
- The home page (`/`) is the journal compose surface (free-writing). `/journal.html` is the reverse-chronological log. The Check-in and CBT are reached from the top-bar nav pills.
- The check-in quiz (`/quiz.html`) shows one item at a time; answers POST to `/api/results`. `/results.html` charts scores over time.
- The thought record (`/cbt.html`) walks through 14 steps and saves to `/api/cbt/submit`. Link to `/cbt.html#list` to open the past-entries list directly.
- If VAPID keys are configured, a toggle in the top bar subscribes the browser to the daily gratitude reminder and the Thursday-morning fortnightly check-in nudge (`services/pushService.js`, in-process schedulers — no cron).
- Guided meditations (`/meditate.html`): pick a type and 5–25 minutes. Claude writes a new script, ElevenLabs voices it, and the server streams it as one MP3 of exactly that length, adding the silences. Held in memory only; nothing is stored.

## Wordless sounds

`/meditate.html` → Wordless plays a chosen sound on repeat. The sounds live in `SOUNDS_DIR`: the MP3s plus a `sounds.json` that sets their titles and order.

```json
[
  { "id": "rain", "title": "Rain on leaves", "file": "rain-on-leaves.mp3" }
]
```

`id` is unique, lowercase letters, digits and hyphens; `file` is a `.mp3` name in the same folder (no paths). Changes apply on the next visit, without a restart. Entries that are invalid, or whose file is missing, empty or unreadable, are left off the list and logged as `noise.unavailable`.

## Notes on the check-in

The check-in is the public-domain **PHQ-9** (including item 9) plus **four extra items** — future outlook, helplessness, self-criticism and irritability — all scored 0–3 over the last 2 weeks. The extras are added into the total, so the maximum is **39** and the result is a personal "Willow score", not a validated PHQ-9 score. Bands are the PHQ-9 cut-offs scaled by 39/27:

| Band              | Score | Standard PHQ-9 (0–27) |
|-------------------|-------|-----------------------|
| Minimal           | 0–6   | 0–4                   |
| Mild              | 7–13  | 5–9                   |
| Moderate          | 14–21 | 10–14                 |
| Moderately severe | 22–28 | 15–19                 |
| Severe            | 29–39 | 20–27                 |

Older **BDI-II** results (20 items, question 9 omitted, max 60) are kept as a read-only archive and shown separately on the results page; the two scores are never converted or plotted together.

This is a self-tracking tool, not a clinical diagnosis. If you are in distress or have thoughts of self-harm, please reach out to a qualified professional or local crisis service.

## File layout

```
willow/
├── package.json
├── pnpm-lock.yaml
├── .env.template          # copy to .env and fill in
├── server.js              # Express app wiring + startup only
├── db.js                  # pg.Pool singleton
├── migrate.js             # schema creation (runs on startup, idempotent)
├── config/env.js          # reads/validates every env var in one place
├── routes/                # one Router per domain, mounted via routes/index.js
├── controllers/           # per-domain request parsing + response shaping (no SQL)
├── services/              # per-domain business logic + pg queries
├── middleware/            # auth gate, CSRF, rate limits, request logging
├── lib/
│   ├── logger.js          # tslog named sub-loggers
│   ├── journal-crypto.js  # AES-256-GCM envelope encryption
│   └── encrypt-rows.js    # bulk (re-)encryption for backfill and rotation
├── scripts/
│   ├── build.js                    # esbuild pipeline: minifies JS/CSS, copies statics to dist/
│   ├── create-user.js              # interactive CLI to create/update the login user
│   ├── import.js / import-history.js  # one-time imports of legacy JSON into PostgreSQL
│   ├── rotate-key.js               # rewrap every encrypted row under a new key
│   └── backfill-encrypt.js         # encrypt pre-encryption plaintext rows in place
├── infra/
│   ├── README.md          # how production is set up (read this first)
│   ├── deploy.conf        # per-app settings for the droplet's deploy script (links, daemon, port)
│   ├── secrets.list       # keys the DigitalOcean secret `willow` must hold
│   ├── nginx.conf         # nginx reverse-proxy config (all traffic → Express)
│   ├── supervisord.conf   # process manager config
│   ├── postgres.sql       # one-time role/database grants
│   └── snapshot.sh        # compare the server's config with these files (manifest lists them)
└── public/                # plain HTML/CSS/JS — login, index (journal), journal.html,
                           # quiz.html, results.html, cbt.html, shared JS modules, sw.js
```

## Deployment

Every push to `main` runs `.github/workflows/deploy.yml`: it builds on the runner, renders `.env` from the
DigitalOcean secret `willow` (keys in `infra/secrets.list`) and ships the release over SSH to the droplet's `deploy`
script, which swaps `current`, restarts the daemon and rolls back if the site doesn't answer. To change a secret:
`doctl secrets set willow --region tor1 --value KEY=value`, then run the Deploy workflow (Actions → Run workflow).
Details: `infra/README.md`.

After the first deploy, SSH in and run:

```bash
cd /home/forge/willow/current
set -a; source ../.env; set +a
node scripts/create-user.js
node scripts/import.js   # only if migrating from the old file-based store
```
