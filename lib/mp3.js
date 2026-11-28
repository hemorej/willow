// Just enough MP3 handling to splice speech and silence into one stream:
// MPEG-1 Layer III, 44.1kHz, 64kbps constant bitrate (ElevenLabs `mp3_44100_64`).
// At a constant bitrate, bytes and seconds are interchangeable.

const BYTES_PER_SECOND = 8000;

/** `bytes` (rounded up to whole frames) of silent mono frames. */
function silence(bytes) {
  const frames = [];
  let length = 0;
  let remainder = 0;
  while (length < bytes) {
    // A frame averages 144 * 64000 / 44100 = 208.98 bytes; padding makes up the fraction.
    remainder += (144 * 64000) % 44100;
    const padded = remainder >= 44100 ? 1 : 0;
    if (padded) remainder -= 44100;
    const frame = Buffer.alloc(208 + padded); // all-zero side info and data decode as silence
    frame.set([0xff, 0xfb, 0x50 | (padded << 1), 0xc4]);
    frames.push(frame);
    length += frame.length;
  }
  return Buffer.concat(frames);
}

/** Size of the frame starting at `at`, or 0 if there isn't a matching frame header there. */
function frameSize(data, at) {
  if (at + 4 > data.length) return 0;
  const isLayer3 = data[at] === 0xff && (data[at + 1] & 0xfe) === 0xfa;
  const is64kAt44100 = (data[at + 2] & 0xfc) === 0x50;
  return isLayer3 && is64kAt44100 ? 208 + ((data[at + 2] >> 1) & 1) : 0;
}

/**
 * The audio frames of an encoded clip, without ID3 tags or the Xing/Info
 * header frame (which describes the clip's own length and would mislead a
 * player mid-stream). Throws if the clip holds no frames in the expected format.
 *
 * @param {Buffer} data
 * @returns {Buffer}
 */
function audioFrames(data) {
  let at = 0;
  if (data.toString('latin1', 0, 3) === 'ID3') {
    // Tag length is a 28-bit "synchsafe" integer, excluding the 10-byte header.
    at = 10 + ((data[6] << 21) | (data[7] << 14) | (data[8] << 7) | data[9]);
  }
  const frames = [];
  while (at < data.length) {
    const size = frameSize(data, at);
    if (!size || at + size > data.length) {
      at += 1; // resynchronise
      continue;
    }
    const frame = data.subarray(at, at + size);
    const header = frame.toString('latin1', 0, 48);
    if (!(frames.length === 0 && (header.includes('Xing') || header.includes('Info')))) frames.push(frame);
    at += size;
  }
  if (!frames.length) throw new Error('No MP3 frames in the expected format');
  return Buffer.concat(frames);
}

module.exports = { BYTES_PER_SECOND, silence, audioFrames };
