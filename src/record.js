// Turns a key and a value into bytes. Refuses anything that would come back different.
import { WwdbError } from './errors.js';

export function checkKey(key) {
  if (typeof key !== 'string' || !key) throw new WwdbError('input', 'Enter a key.');
  // Half of an emoji has no UTF-8 form, so different keys could end up as the same record.
  if (/\p{Surrogate}/u.test(key)) throw new WwdbError('input', 'This key contains a broken character.');
}

export function pack(key, value, { recordBytes }, platform) {
  checkKey(key);
  if (value === undefined) throw new WwdbError('input', 'Enter a value.');
  const refuse = what => { throw new WwdbError('input', `WWDB can't store ${what}.`); };
  let json;
  try {
    json = JSON.stringify({ k: key, v: value }, function (_, v) {
      if (typeof v === 'number' && !Number.isFinite(v)) refuse(String(v));
      if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') refuse(`a ${typeof v}`);
      if (v instanceof Map || v instanceof Set) refuse('a Map or a Set');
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
