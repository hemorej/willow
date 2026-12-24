// AES-256-GCM encryption for journal entries, check-ins and CBT records, with a
// version tag on every ciphertext so a key rotation can tell which key encrypted
// which row (see scripts/rotate-key.js) without needing an all-or-nothing cutover.
//
// Envelope format: "v<version>a:<iv base64>:<authTag base64>:<ciphertext base64>"
//
// The "a" means the ciphertext is bound to where it is stored: its location,
// "<table>.<column>.<row id>" (the filename for cbt_entries), is authenticated
// with it, so a value copied to another row fails to decrypt. Envelopes without
// the "a" predate this and are still readable; scripts/backfill-encrypt.js
// rewrites them.

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Read a 32-byte AES key from a hex env var.
 * @param {string} envVar
 * @returns {Buffer|null} null if the var is unset; throws if it's the wrong length.
 */
function loadKey(envVar) {
  const raw = process.env[envVar];
  if (!raw) return null;
  const key = Buffer.from(raw, 'hex');
  if (key.length !== 32) {
    throw new Error(`${envVar} must be 32 bytes encoded as 64 hex characters`);
  }
  return key;
}

const CURRENT_VERSION = parseInt(process.env.JOURNAL_ENC_KEY_VERSION || '1', 10);

// Keys are looked up by version. Only the current version is needed for new
// writes; older versions are kept only so rows encrypted under a since-rotated
// key stay readable (e.g. mid-rotation, before scripts/rotate-key.js has
// rewrapped every row).
const KEYS = new Map();
const currentKey = loadKey('JOURNAL_ENC_KEY');
if (currentKey) KEYS.set(CURRENT_VERSION, currentKey);

const prevKey = loadKey('JOURNAL_ENC_KEY_PREV');
const prevVersion = parseInt(process.env.JOURNAL_ENC_KEY_PREV_VERSION || '', 10);
if (prevKey && Number.isInteger(prevVersion)) KEYS.set(prevVersion, prevKey);

const ENCRYPTION_ENABLED = KEYS.size > 0;

/** Look up the key for a given envelope version, or throw if it isn't loaded. */
function keyFor(version) {
  const key = KEYS.get(version);
  if (!key) throw new Error(`No encryption key configured for version ${version}`);
  return key;
}

/**
 * Encrypt a string into an envelope (format above).
 * @param {string|null|undefined} plaintext null/undefined pass through as null.
 * @param {string} location Where it will be stored: "<table>.<column>.<row id>".
 * @returns {string|null} The plaintext itself if no key is configured.
 */
function encryptText(plaintext, location) {
  if (plaintext === null || plaintext === undefined) return null;
  if (!ENCRYPTION_ENABLED) return String(plaintext);
  const key = keyFor(CURRENT_VERSION);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(location));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${CURRENT_VERSION}a:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

// A 12-byte IV and 16-byte tag, so ordinary text with colons in it doesn't match.
const ENVELOPE_RE = /^v(\d+)(a?):([A-Za-z0-9+/]{16}):([A-Za-z0-9+/]{22}==):([A-Za-z0-9+/]*={0,2})$/;

/** True if `value` looks like an encryption envelope this module produced. */
function isEnvelope(value) {
  return typeof value === 'string' && ENVELOPE_RE.test(value);
}

/** True for an envelope that is bound to its location. */
function isBound(value) {
  return isEnvelope(value) && ENVELOPE_RE.exec(value)[2] === 'a';
}

/**
 * Decrypt an envelope produced by {@link encryptText}. A non-envelope string is
 * returned unchanged (legacy rows written before encryption existed).
 * @param {string|null|undefined} envelope
 * @param {string} location Where it was read from, as given to {@link encryptText}.
 * @returns {string|null}
 */
function decryptText(envelope, location) {
  if (envelope === null || envelope === undefined) return null;
  const match = ENVELOPE_RE.exec(envelope);
  if (!match) return envelope; // legacy plaintext row from before encryption was added
  const [, versionStr, bound, ivB64, tagB64, ctB64] = match;
  const key = keyFor(parseInt(versionStr, 10));
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ctB64, 'base64');
  // Without authTagLength, Node also accepts truncated (easier to forge) tags.
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  if (bound) decipher.setAAD(Buffer.from(location));
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

// data JSONB columns hold structured records. We encrypt the whole thing and
// store it back as JSONB by wrapping the envelope string in a plain object,
// so the column type/storage doesn't need to change.
/**
 * Encrypt an arbitrary value for storage in a JSONB column: JSON-stringify,
 * encrypt, and wrap as `{ enc: "<envelope>" }` so the column stays valid JSONB.
 * @returns {{enc: string}|*|null} The value itself if no key is configured.
 */
function encryptJSON(value, location) {
  if (value === null || value === undefined) return null;
  if (!ENCRYPTION_ENABLED) return value;
  return { enc: encryptText(JSON.stringify(value), location) };
}

/**
 * True only for what {@link encryptJSON} produces: an object whose sole key is
 * `enc`, holding an envelope. A plaintext record may have its own `enc` field.
 */
function isWrapper(value) {
  return typeof value === 'object' && value !== null &&
    Object.keys(value).length === 1 && isEnvelope(value.enc);
}

/**
 * Inverse of {@link encryptJSON}. A stored value that isn't a `{ enc }` wrapper
 * is returned as-is (legacy plaintext JSONB rows).
 */
function decryptJSON(stored, location) {
  if (stored === null || stored === undefined) return null;
  if (isWrapper(stored)) {
    return JSON.parse(decryptText(stored.enc, location));
  }
  return stored; // legacy plaintext row from before encryption was added
}

module.exports = {
  ENCRYPTION_ENABLED,
  CURRENT_VERSION,
  encryptText,
  decryptText,
  encryptJSON,
  decryptJSON,
  isBound,
  isWrapper
};
