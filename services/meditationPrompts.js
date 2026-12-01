// What Claude is asked to write. Edit the wording here; nothing in this file is
// sent to the browser.

/**
 * Per type: `speechShare` is the fraction of a 5-minute session spent speaking
 * (longer sessions speak proportionally less), `guidance` is the practice itself.
 */
const TYPES = {
  breathing: {
    label: 'Breathing',
    speechShare: 0.38,
    guidance: 'A breathing meditation. Rest attention on the natural breath: where it is felt, its rhythm, ' +
      'the pause between breaths, and gently returning when the mind wanders. Never ask the listener to hold ' +
      'their breath or to force a pattern; any counting is optional and follows their own pace.'
  },
  body: {
    label: 'Body anchor',
    speechShare: 0.45,
    guidance: 'A body anchor meditation. Use physical sensation as the anchor: contact with the ground or seat, ' +
      'weight, temperature, and an unhurried tour through parts of the body, then resting with one anchor ' +
      'they can return to. Invite noticing, not changing. Offer another anchor if a part of the body is uncomfortable.'
  },
  walking: {
    label: 'Walking',
    speechShare: 0.38,
    guidance: 'A walking meditation, for someone already walking, indoors or outdoors, with a phone locked in a ' +
      'pocket. Eyes stay open. Attention moves between the feet, the movement of the body, sounds and sights, ' +
      'with reminders to stay aware of surroundings, traffic and footing. Never ask them to close their eyes, ' +
      'sit, lie down or stop looking where they are going. Assume nothing about the weather or place.'
  },
  compassion: {
    label: 'Self-compassion',
    speechShare: 0.45,
    guidance: 'A self-compassion and loving-kindness meditation. Begin with kindness toward oneself, using short ' +
      'phrases of goodwill, then widen to someone easy to care about, others, and return. Make clear that ' +
      'whatever they feel, including nothing at all, is fine.'
  }
};

const SYSTEM = `You write scripts for spoken guided meditations. A text-to-speech voice reads your script slowly and calmly, and the app adds silence between segments, so you never write the silence yourself.

How to write:
- Plain spoken English only: no headings, lists, stage directions, bracketed cues, markup, emoji or words like "pause".
- Speak directly to one listener, warmly and simply, in short sentences that are easy to follow with eyes closed or while moving.
- Each segment is one small instruction or reflection of one to four sentences that makes sense after a stretch of quiet.
- Invite rather than command. There is no right way to feel.
- Do not mention durations, minutes, recordings, apps, bells or music. Make no medical or therapeutic claims.
- Keep breathing natural and gentle.

Structure:
- "segments": the opening and the body of the practice, in order. The first welcomes the listener and helps them arrive.
- "pause": how much quiet should follow, from 1 (a breath or two) to 5 (a long rest in the practice).
- "optional": true only for body segments that could be dropped without the practice losing its thread. The first segment is never optional.
- "closing": one to three short segments that bring the listener gently back and end the practice.

Meet the requested word count closely: too many words will not fit in the session.`;

const IMAGERY = ['still water', 'early morning light', 'tides', 'a tree in a light wind', 'warm stone',
  'slow clouds', 'soft rain', 'leaves in a stream', 'a wide field', 'embers', 'a mountain at dusk', 'no imagery at all, only direct sensation'];
const OPENINGS = ['begin by noticing sounds', 'begin with the weight of the body', 'begin with a single unhurried breath',
  'begin by acknowledging whatever kind of day it has been', 'begin with the feeling of the air', 'begin by letting the shoulders soften'];

/** Spoken words per second at the slow pace used, as measured by scripts/voice-sample.js. */
const WORDS_PER_SECOND = 2;

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** The user message for one session. Imagery and opening vary between runs. */
function buildRequest(type, minutes) {
  const config = TYPES[type];
  const share = config.speechShare - (minutes - 5) * 0.007;
  const words = Math.round((minutes * 60 * share * WORDS_PER_SECOND) / 10) * 10;
  const segments = Math.max(6, Math.round(words / 30));
  return {
    words,
    prompt: `${config.guidance}

Length: about ${words} words in total, including the closing, in about ${segments} segments plus the closing.
For this session, ${pick(OPENINGS)}. Imagery to draw on lightly: ${pick(IMAGERY)}.`
  };
}

module.exports = { TYPES, SYSTEM, WORDS_PER_SECOND, buildRequest };
