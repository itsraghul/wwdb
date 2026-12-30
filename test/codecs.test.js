import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as chess from '../src/codecs/chess.js';
import * as playlist from '../src/codecs/playlist.js';
import * as setlist from '../src/codecs/setlist.js';
import * as calendar from '../src/codecs/calendar.js';
import * as deck from '../src/codecs/deck.js';
import { toPixels, fromPixels } from '../src/codecs/pixels.js';

const videos = Array.from({ length: 256 }, (_, i) => 'video' + i), day = '2027-01-01';
const codecs = {
  chess: b => chess.decode(chess.encode(b)),
  playlist: b => playlist.decode(playlist.encode(b, videos), videos),
  calendar: b => calendar.decode(calendar.encode(b, day), day),
  deck: b => deck.decode(deck.encode(b)),
  pixels: b => fromPixels(toPixels(b).cells),
};
for (const [name, trip] of Object.entries(codecs)) test(`${name} round trips`, () => {
  for (const size of [0, 1, 2, 25, 26, 27, 54, 55, 100, 300]) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill);
    assert.deepEqual(trip(b), b, `${size} bytes`);
  }
});
test('chess output is unchanged, so saved games stay readable', () => {
  assert.deepEqual(chess.encode(new TextEncoder().encode('Asha')), [['g4', 'a5', 'e4', 'g5', 'f3', 'h6', 'h4', 'Na6']]);
});
test('bad input is refused', () => {
  assert.throws(() => chess.decode([['e4', 'Ke4']]));
  assert.throws(() => chess.decode([]));
  assert.throws(() => playlist.decode(['nope'], videos));
  assert.throws(() => deck.decode([]));
  assert.throws(() => deck.decode([Array(52).fill(1)]));
  const m = calendar.encode([1, 2, 3], day);
  assert.throws(() => calendar.decode([m[0], m[2]], day));
});
test('setlist round trips without repeating a video, up to its limit', () => {
  for (const size of [0, 1, 2, 20, 79, 208, setlist.MAX_BYTES]) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), videos = setlist.encode(b);
    assert.equal(new Set(videos).size, videos.length);
    assert.deepEqual(setlist.decode(videos), b, `${size} bytes`);
  }
  assert.throws(() => setlist.encode(new Uint8Array(setlist.MAX_BYTES + 1)));
  const v = setlist.encode([1, 2, 3]), unused = Array.from({ length: 256 }, (_, i) => i).find(i => !v.includes(i));
  for (const bad of [[], [...v, v[0]], [...v, unused], [...v, 256]]) assert.throws(() => setlist.decode(bad));
  assert.deepEqual(setlist.encode(new TextEncoder().encode('Asha')), [97,30,65,74,1]);
});
