// ElevenLabs text-to-speech: one short piece of script in, MP3 frames out.

const { setTimeout: sleep } = require('timers/promises');
const { audioFrames } = require('../lib/mp3');
const { ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID } = require('../config/env');

const MODEL = 'eleven_multilingual_v2';
const SPEED = 0.9; // 0.7 (slowest) to 1.2
const ATTEMPTS = 3;
const TIMEOUT_MS = 30 * 1000;

/**
 * @param {string} text
 * @param {object} options
 * @param {string} [options.previousText] what was said just before, for a consistent tone
 * @param {AbortSignal} [options.signal]
 * @param {string} [options.model]
 * @returns {Promise<Buffer>}
 */
async function speak(text, { previousText, signal, model = MODEL } = {}) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(ELEVENLABS_VOICE_ID)}/stream?output_format=mp3_44100_64`;
  for (let attempt = 1; ; attempt++) {
    let retryable = true;
    try {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          model_id: model,
          previous_text: previousText || undefined,
          voice_settings: { speed: SPEED }
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      if (!response.ok) {
        retryable = response.status === 429 || response.status >= 500;
        // The error body names the problem (bad key, unknown voice, quota) and holds no script text we care to keep.
        const detail = await response.json().then((b) => b.detail?.status || b.detail?.code, () => '');
        throw new Error(`ElevenLabs returned ${response.status} ${detail || ''}`.trim());
      }
      const body = Buffer.from(await response.arrayBuffer());
      retryable = false; // a clip in the wrong format would come back the same, and cost again
      return audioFrames(body);
    } catch (err) {
      if (!retryable || attempt === ATTEMPTS || signal?.aborted) throw err;
      await sleep(attempt * 1000, undefined, { signal });
    }
  }
}

module.exports = { speak };
