// Asks Claude for a fresh meditation script. Only the type and duration are
// sent: never journal, check-in or CBT data.

const Anthropic = require('@anthropic-ai/sdk');
const { SYSTEM, buildRequest } = require('./meditationPrompts');

const MODEL = 'claude-sonnet-5-5';
const TIMEOUT_MS = 60 * 1000;

const SEGMENT = {
  type: 'object',
  properties: { text: { type: 'string' }, pause: { type: 'integer' }, optional: { type: 'boolean' } },
  required: ['text', 'pause', 'optional'],
  additionalProperties: false
};
const SCHEMA = {
  type: 'object',
  properties: {
    segments: { type: 'array', items: SEGMENT },
    closing: { type: 'array', items: { type: 'string' } }
  },
  required: ['segments', 'closing'],
  additionalProperties: false
};

/**
 * Validate and tidy Claude's reply. `words` bounds the total text, which also
 * bounds what is then sent to the (paid) voice service.
 */
function parseScript(json, words) {
  let script;
  try {
    script = JSON.parse(json);
  } catch {
    // The parser's own message quotes the text, which must stay out of the logs.
    throw new Error('Script was not valid JSON');
  }
  const clean = (text) => String(text).trim();
  const segments = script.segments
    .map((s) => ({ text: clean(s.text), pause: Math.min(5, Math.max(1, s.pause)), optional: Boolean(s.optional) }))
    .filter((s) => s.text);
  const closing = script.closing.map(clean).filter(Boolean).slice(0, 3);
  if (!segments.length || !closing.length) throw new Error('Script is missing segments or a closing');
  const length = [...segments.map((s) => s.text), ...closing].join(' ').length;
  if (length > words * 12) throw new Error('Script is far longer than requested');
  return { segments, closing };
}

/**
 * @param {string} type
 * @param {number} minutes
 * @param {AbortSignal} signal
 */
async function writeScript(type, minutes, signal) {
  const client = new Anthropic({ timeout: TIMEOUT_MS });
  const { words, prompt } = buildRequest(type, minutes);
  const message = await client.beta.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: prompt }]
  }, { signal }).finalMessage();

  if (message.stop_reason !== 'end_turn') throw new Error(`Script generation stopped: ${message.stop_reason}`);
  // After a fallback, only the text that follows the last switch is the answer.
  const switched = message.content.map((b) => b.type).lastIndexOf('fallback');
  const json = message.content.slice(switched + 1).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return parseScript(json, words);
}

module.exports = { writeScript, parseScript };
