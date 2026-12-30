// Bytes <-> a playlist that never repeats a video. Each video is a digit whose base is the number
// of videos not used yet, so 256 videos hold up to 209 bytes. Returns numbers from 0 to 255.
import { toBig, fromBig } from './bigint.js';
export const MAX_BYTES = 209; // 256! is just over 2^1683, and the leading 1 takes the rest
const all = () => Array.from({ length: 256 }, (_, i) => i);

export function encode(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error('Too many bytes for one playlist');
  let n = toBig([1, ...bytes]); // the leading 1 protects leading zeros
  const pool = all(), out = [];
  while (n > 0n) {
    const base = BigInt(pool.length);
    out.push(pool.splice(Number(n % base), 1)[0]);
    n /= base;
  }
  return out;
}
export function decode(videos) {
  const pool = all(), digits = [];
  for (const v of videos) {
    const at = pool.indexOf(v);
    if (at < 0) throw new Error('A video is repeated or unknown');
    digits.push([BigInt(at), BigInt(pool.length)]);
    pool.splice(at, 1);
  }
  if (!digits.length || digits.at(-1)[0] === 0n) throw new Error('A video is missing or extra'); // encode never ends on zero
  let n = 0n;
  for (const [at, base] of digits.reverse()) n = n * base + at;
  const data = fromBig(n, Math.ceil(n.toString(16).length / 2));
  if (data[0] !== 1) throw new Error('Not a WWDB playlist');
  return data.slice(1);
}
