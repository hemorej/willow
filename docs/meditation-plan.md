# Guided meditations: plan

Status: phase 1 (iPhone test) passed on 2026-11-28; generation, pacing and page are built; voice calibration and live testing remain. The test code is in pull request #62 for reference.

## Requirements

- A **Meditate** nav pill opens `/meditate.html`.
- Types: breathing, body anchor, walking, self-compassion / loving-kindness (one blended type).
- Select a type, optionally change the duration (5 to 25 **minutes**, in 5-minute steps, default 10), press **Begin**. No other inputs.
- Claude writes a new script every run.
- One preset ElevenLabs voice, calm and slow. No bells, music or ambient sound.
- Streamed to the browser with no intermediate files.
- Final length within ±1 minute of the chosen duration.
- Plays on an iPhone with the screen locked.
- Resumes where it left off after a call or dropped connection.
- Nothing is saved. No journal, check-in or CBT data is sent to either provider.

### Assumptions

- English only.
- No type preselected; Begin is disabled until one is picked. Duration resets to 10 each visit.
- Controls are pause/resume and stop.
- Paused or disconnected time doesn't count toward the duration; the silence at the start does.
- After an interruption, resuming may need a tap on the lock screen's play button.

## Design

A meditation is mostly silence, so the server controls the silence and produces **one MP3 of a length fixed in advance**.

- Format: `mp3_44100_64`, mono, constant bitrate: 8,000 bytes per second.
- Total length = chosen minutes × 60 × 8,000 bytes (rounded to whole frames). 25 minutes is about 12 MB.
- Because the length is known at the start, the server can send `Content-Length` and answer `Range` requests (`206`), which iPhone Safari expects and resume needs. A range that isn't generated yet waits until it is.
- Audio is appended to an in-memory buffer: ElevenLabs speech, then silent frames sized from each segment's pause weight. After each segment the remaining pauses are recalculated.

### Flow

1. On the Begin tap, the page creates a random session id, sends `POST /api/meditations` (`id`, `type`, `minutes`, CSRF header), and **in the same tap** sets `audio.src` and calls `play()`. Waiting for the POST first would lose the user gesture on iOS.
2. `GET /api/meditations/:id/audio` waits briefly if the POST hasn't arrived yet. Only the POST can start a paid generation.
3. The stream opens with silence, extended in real time until the first words are ready (90 s at most), so the phone can be locked straight away. `GET /api/meditations/:id` reports `preparing`, `ready` or `failed`.
4. Claude returns segments: `{ text, pauseWeight }`.
5. Each segment goes to ElevenLabs (with `previous_text` for continuity) and into the buffer, a little ahead of playback or faster.
6. The closing is voiced first and placed so it ends at the end of the file.

### Sessions

- One at a time: starting a new one discards the old.
- Discarded on stop (`DELETE`), about 15 minutes after the expected end, or on server restart (including deploys). Long pauses past that need a new meditation.
- On resume after a dropped connection, the page reloads the source and seeks to the last position.

### Duration

- Word budget per type: `seconds × speech share × spoken words per second`. Calibrate the last figure after choosing the voice.
- Budget speech conservatively: extra silence is easy to absorb, overrun is not.
- If speech would overrun, shorten pauses to a per-type minimum, then drop optional body segments. Always keep the closing.

### Script generation

- `@anthropic-ai/sdk`, `claude-opus-5-5`, effort `low`, structured output, streaming.
- The whole script is generated in one request.
- Include server-side refusal fallbacks (`server-side-fallback-2026-07-01`, `fallbacks: "default"`) and check `stop_reason`.
- Per-type config: guidance, speech share, minimum and maximum pause.
- Variety: the server picks imagery and opening style at random.
- Rules: gentle breathing with no long holds; walking keeps eyes open and attention on surroundings; plain spoken text only; no medical claims; spoken closing.
- If the opening silence proves too long, switch to generating the script in parts.

### Voice

- One fixed voice, set by `ELEVENLABS_VOICE_ID`, used for every session.
- Shortlist calm "Infinity" voices (permanent notice period). Avoid the Default voices, which [expire on 31 December 2026](https://elevenlabs.io/docs/help-center/product/voices/my-voices/what-are-default-voices.md).
- Compare Multilingual v2 and v4 by ear.
- Account: paid plan (Starter), server-side key sent as `xi-api-key`, restricted to the endpoints used, with a credit limit.
- `speed` about 0.8 (range 0.7 to 1.2) on models that support it.
- Silence is inserted by the server, so no SSML break tags are needed.

## Code changes

| File | Change |
|------|--------|
| `routes/meditationRoutes.js` (mount in `routes/index.js`) | `POST /api/meditations`, `GET /api/meditations/:id/audio`, `DELETE /api/meditations/:id`; `validateCsrf` on POST and DELETE |
| `controllers/meditationController.js` | Whitelist type and minutes, validate id, handle ranges |
| `services/meditationService.js` | Sessions and pacing |
| `services/meditationScript.js`, `services/meditationVoice.js` | Claude and ElevenLabs calls |
| `scripts/voice-sample.js` | Voice audition and speaking-rate calibration |
| `services/meditationPrompts.js` | Claude prompts: one shared system prompt plus a config per type. Server-side only, version controlled |
| `lib/mp3.js` | Silent frames, frame-aligned lengths, header stripping |
| `middleware/rateLimit.js` | Limit on starts (suggest 10 per hour) |
| `public/meditate.html` | Type chips, duration stepper, Begin, player; Media Session metadata |
| Nav in each page | Meditate pill |
| `config/env.js`, `.env.template`, `infra/env.example` | `ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`; feature hidden if unset |
| `lib/logger.js` users | `meditation` domain: type, minutes, timings, errors. Never script text |
| `package.json` | Add `@anthropic-ai/sdk` (`pnpm-workspace.yaml` requires releases at least 3 days old) |
| `CLAUDE.md`, `README.md` | Document the feature |

No database changes. The audio response sends `X-Accel-Buffering: no`, so nginx needs no config change if the test confirms it.

## Phases

### 1. iPhone test (go / no-go): passed

A throwaway endpoint behind login that slowly generates a fixed-length 25-minute MP3 from a few short speech clips and silence, with no Claude calls. Pushing to `main` deploys to production, so it needs a deliberate, temporary merge (or a test run over HTTPS some other way).

Pass criteria, on the iPhone, in Safari and from the home screen:

- Starts from one tap.
- Plays the full 25 minutes locked, including long silences, on mobile data.
- Resumes after a phone call and after airplane mode.
- Lock screen pause/play works.
- No clicks or gaps where speech meets silence; reported time stays accurate.
- Login cookie is sent with audio requests, and the `no-store` header on `/api/*` doesn't break playback.

If it fails, revisit the design before building further.

### 2. Voice audition

Pick voice, model and speed; measure words per second.

### 3. Generation and pacing

Script service, voice calls, buffer and pacing. Check all 4 types at all 5 durations come out within ±1 minute, and that two runs differ.

### 4. Page

UI, resume, errors, then docs.

## Failures

- Provider call fails: retry once or twice. Before any speech, end the session and show a message. Midway, skip an optional segment; if the closing can't be made, end and show a message.
- Missing or invalid keys: hide the feature or fail the POST clearly.
- Range requests count toward the global limit (300 per 15 minutes); check real usage in phase 1.

## Cost (estimate)

A 10-minute session is roughly 2,000 to 2,500 characters: about $0.20 of voice at $0.08 per 1,000 (<https://elevenlabs.io/pricing/api>, checked 2026-11-28) plus a few cents for Claude.
