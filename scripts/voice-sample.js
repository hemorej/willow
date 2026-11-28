// Speaks one passage with the configured voice, to audition it and to calibrate
// WORDS_PER_SECOND in services/meditationPrompts.js. Uses ElevenLabs credits.
//
// Usage: node scripts/voice-sample.js <output-dir> [model ...]

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { speak } = require('../services/meditationVoice');
const { BYTES_PER_SECOND } = require('../lib/mp3');

const PASSAGE = 'Welcome. Let yourself arrive, just as you are. There is nothing you need to do right now. ' +
  'Notice the breath moving in, and moving out. You do not have to change it. ' +
  'When your attention wanders, that is all right. Gently come back to the next breath.';

async function main() {
  const [dir, ...models] = process.argv.slice(2);
  if (!dir) throw new Error('Usage: node scripts/voice-sample.js <output-dir> [model ...]');
  fs.mkdirSync(dir, { recursive: true });
  for (const model of models.length ? models : ['eleven_multilingual_v2', 'eleven_v4']) {
    try {
      const audio = await speak(PASSAGE, { model });
      const file = path.join(dir, `${model}.mp3`);
      fs.writeFileSync(file, audio);
      const length = audio.length / BYTES_PER_SECOND;
      console.log(`${file}: ${length.toFixed(1)}s, ${(PASSAGE.split(/\s+/).length / length).toFixed(2)} words per second`);
    } catch (err) {
      console.error(`${model}: ${err.message}`);
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
