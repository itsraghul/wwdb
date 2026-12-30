// Turns a key and a value into bytes. Refuses anything that would come back different.
import { WwdbError } from './errors.js';

// Keys that start like this hold the pieces of RAID records. Only src/raid.js may save them, or an ordinary save
// could replace what RAID gives back. See the `raid` option of put().
export const PREFIX = 'raid:';

// Only for a new database: one that already exists must still open. Anyone with a copy can guess as fast as they like.
export const SHORTEST_PASSPHRASE = 8;
export function checkNewPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < SHORTEST_PASSPHRASE) throw new WwdbError('passphrase', `A new database needs a passphrase of at least ${SHORTEST_PASSPHRASE} characters.`);
}

export function checkKey(key) {
  if (typeof key !== 'string' || !key) throw new WwdbError('input', 'Enter a key.');
  // Half of an emoji has no UTF-8 form, so different keys could end up as the same record.
  if (/\p{Surrogate}/u.test(key)) throw new WwdbError('input', 'This key contains a broken character.');
}

// What JSON can hold and give back: null, true, false, text, numbers, lists and plain objects.
const isPlain = v => { const proto = Object.getPrototypeOf(v); return proto === null || Object.getPrototypeOf(proto) === null; };
const kindOf = v => { try { return v.constructor.name || 'object'; } catch { return 'object'; } };

export function pack(key, value, { recordBytes }, platform, raid = false) {
  checkKey(key);
  if (!raid && key.startsWith(PREFIX)) throw new WwdbError('input', `Keys that start with "${PREFIX}" are kept for RAID records. Choose another.`);
  if (value === undefined) throw new WwdbError('input', 'Enter a value.');
  const refuse = what => { throw new WwdbError('input', `WWDB can't store ${what}.`); };
  let json;
  try {
    json = JSON.stringify({ k: key, v: value }, function (name) {
      const v = this[name]; // as it was given, before any toJSON() changes it
      if (typeof v === 'number' && !Number.isFinite(v)) refuse(String(v));
      if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') refuse(`a ${typeof v}`);
      if (v instanceof Promise) refuse('a Promise. Wait for it with "await" first');
      if (v && typeof v === 'object' && !Array.isArray(v) && !isPlain(v)) refuse(`a value of type ${kindOf(v)}, because it would come back different`);
      if (typeof v?.toJSON === 'function') refuse('something with its own toJSON()');
      if (v === undefined && Array.isArray(this)) refuse('an empty place in a list');
      return v;
    });
  } catch (e) { throw e instanceof WwdbError ? e : new WwdbError('input', "WWDB can't store this value, because it contains itself."); }
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > recordBytes) throw new WwdbError('limit', `Records on ${platform} can be up to ${recordBytes} bytes. This one is ${bytes.length}.`);
  return bytes;
}

// Save numbers grow with time, so an old version restored by hand never looks newer than a later save.
const START = Date.UTC(2026, 0, 1);
export const nextSave = (now, old) => Math.max(1, Math.floor((now - START) / 1000), ...old.map(n => n + 1));
