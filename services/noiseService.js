// Wordless sounds: the list in SOUNDS_DIR/sounds.json, checked against the
// files actually there. Read afresh on every call, so edits need no restart.

const fs = require('fs/promises');
const path = require('path');
const { SOUNDS_DIR } = require('../config/env');
const { getLogger } = require('../lib/logger');

const logger = getLogger('noise');

const MANIFEST = 'sounds.json';
const ID = /^[a-z0-9-]{1,40}$/;
// A bare .mp3 file name: no folders, no leading dot.
const FILE = /^[^./\\\0][^/\\\0]*\.mp3$/i;

/** Why `entry` can't be listed, or null if its fields are fine. */
function invalidReason(entry, seen) {
  if (!entry || typeof entry !== 'object') return 'not_an_object';
  if (typeof entry.id !== 'string' || !ID.test(entry.id)) return 'bad_id';
  if (seen.has(entry.id)) return 'duplicate_id';
  if (typeof entry.title !== 'string' || !entry.title.trim()) return 'bad_title';
  if (typeof entry.file !== 'string' || !FILE.test(entry.file)) return 'bad_file_name';
  return null;
}

/** Stats for a readable, non-empty file; throws with a short reason otherwise. */
async function inspect(file) {
  const full = path.join(SOUNDS_DIR, file);
  const stats = await fs.stat(full);
  if (!stats.isFile()) throw new Error('not_a_file');
  if (!stats.size) throw new Error('empty');
  await fs.access(full, fs.constants.R_OK);
  return stats;
}

/**
 * The sounds that can be played right now, in manifest order. Bad entries are
 * logged and left out. Throws if the manifest itself can't be used.
 *
 * @returns {Promise<{ id: string, title: string, file: string, version: string }[]>}
 */
async function list() {
  const entries = JSON.parse(await fs.readFile(path.join(SOUNDS_DIR, MANIFEST), 'utf8'));
  if (!Array.isArray(entries)) throw new Error('manifest_not_a_list');

  const sounds = [];
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    let reason = invalidReason(entry, seen);
    if (!reason) {
      seen.add(entry.id);
      try {
        const stats = await inspect(entry.file);
        sounds.push({
          id: entry.id,
          title: entry.title.trim(),
          file: entry.file,
          version: `${Math.trunc(stats.mtimeMs)}-${stats.size}`
        });
      } catch (err) {
        reason = err.code || err.message;
      }
    }
    if (reason) logger.warn('noise.unavailable', { index, id: String(entry?.id), reason });
  }
  return sounds;
}

module.exports = { list };
