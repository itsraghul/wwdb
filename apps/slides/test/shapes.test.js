// The shapes format on its own, without Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encode, decode, isOurs, PER_SLIDE, SIZE } from '../../../src/codecs/shapes.js';
import { checkFormat } from '../../../src/checks.js';
import { seeded } from '../../../sim/kit.js';

const sizes = [0, 1, 2, 43, 44, 45, 46, 92, 93, 129, 300, 541];
const shuffled = (list, random) => list.map(x => [random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

test('shapes keep every promise of a format', async () => { await checkFormat({ encode, decode }); });

test('shapes round trip, whatever order each slide lists them in', () => {
  const random = seeded(1);
  for (const size of sizes) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), deck = encode(b);
    assert.equal(deck.flat().length, Math.ceil(size / 2) + 2, 'two bytes in a shape, and two more shapes');
    assert.ok(deck.every((s, i) => s.length === PER_SLIDE || i === deck.length - 1));
    assert.deepEqual(decode(deck), b);
    assert.deepEqual(decode(deck.map(s => shuffled(s, random))), b);
  }
});

test('small rounding does no harm', () => {
  const random = seeded(2), off = n => (random() * 2 - 1) * n, b = new Uint8Array(randomBytes(200));
  const dim = hex => '#' + [1, 3, 5].map(i => Math.min(255, Math.max(0, parseInt(hex.slice(i, i + 2), 16) + Math.round(off(3)))).toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 20; i++) assert.deepEqual(decode(encode(b).map(s => s.map(x => ({ ...x, x: x.x + off(0.99), y: x.y + off(0.99), fill: dim(x.fill) })))), b);
});

test('shapes output is unchanged, so saved decks stay readable', async () => {
  assert.deepEqual(encode(Uint8Array.of(0, 255, 7)), [[
    { type: 'RECTANGLE', fill: '#ff0000', x: 6, y: 24 }, { type: 'RECTANGLE', fill: '#ffcc00', x: 166, y: 48 },
    { type: 'RECTANGLE', fill: '#cc9966', x: 242, y: 6 }, { type: 'STAR_5', fill: '#cc0033', x: 396, y: 42 },
  ]]);
  // Long enough to hold every type, colour and step.
  const all = JSON.stringify(encode(Uint8Array.from({ length: 2048 }, (_, i) => i * 37 + (i >> 8) * 11)));
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(all));
  assert.equal(Buffer.from(d).toString('hex').slice(0, 24), '80d2a201bc36097b6141422c');
});

test('every shape fits on a slide, apart from its neighbours', () => {
  for (const fill of [0, 255]) for (const s of encode(new Uint8Array(200).fill(fill))) {
    for (const a of s) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + SIZE.width <= 720 && a.y + SIZE.height <= 405, JSON.stringify(a));
      assert.ok(s.every(b => a === b || a.x + SIZE.width <= b.x || b.x + SIZE.width <= a.x || a.y + SIZE.height <= b.y || b.y + SIZE.height <= a.y));
    }
  }
});

test('shapes refuse anything they did not write', () => {
  const clean = encode(Uint8Array.from({ length: 120 }, (_, i) => i * 41 % 256)), last = clean.length - 1;
  const swap = (a, b, ...keys) => { for (const k of keys) [a[k], b[k]] = [b[k], a[k]]; };
  const cases = {
    'another type': d => { d[0][5].type = d[0][5].type === 'SUN' ? 'MOON' : 'SUN'; },
    'an unknown type': d => { d[0][5].type = 'TEXT_BOX'; },
    'no type': d => { delete d[0][5].type; },
    'another of our colours': d => { d[0][5].fill = d[0][5].fill === '#ff0000' ? '#ff6600' : '#ff0000'; },
    'an unknown colour': d => { d[0][5].fill = '#123456'; },
    'no colour': d => { delete d[0][5].fill; },
    'moved by one step': d => { d[0][5].x += (d[0][5].x - 6) % 118 ? -6 : 6; },
    'moved by half a step': d => { d[0][5].y += 3; },
    'moved off the slide': d => { d[0][0].x = -200; },
    'moved far away': d => { d[0][0].x = 7200; },
    'no position': d => { delete d[0][5].x; },
    'moved into another cell': d => { d[0][5].x -= 118; },
    'moved to another slide': d => { d[last].push(d[0].pop()); },
    'two swapped': d => { swap(d[0][5], d[0][6], 'type', 'fill'); },
    'two swapped between slides': d => { swap(d[0][5], d[1][5], 'type', 'fill', 'x', 'y'); },
    'first removed': d => { d[0].shift(); },
    'one removed from the middle': d => { d[0].splice(9, 1); },
    'last removed': d => { d[last].pop(); },
    'copied': d => { d[0].push(d[0][5]); },
    'first slide removed': d => { d.shift(); },
    'last slide removed': d => { d.pop(); },
    'slides swapped': d => { [d[0], d[1]] = [d[1], d[0]]; },
    'a slide copied': d => { d.splice(1, 0, d[1]); },
    'an empty slide': d => { d.splice(1, 0, []); },
    'nothing left': d => { d.length = 0; },
    'nothing on any slide': d => { d.splice(0, d.length, []); },
    'one shape left': d => { d.splice(0, d.length, [d[0][0]]); },
    'one more at the end': d => { d[last].push(encode(new Uint8Array(300))[last][d[last].length]); },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    const deck = structuredClone(clean);
    hurt(deck);
    assert.throws(() => decode(deck), Error, what);
  }
  for (const nothing of [undefined, null, {}]) assert.throws(() => decode(nothing));
  assert.deepEqual([...decode(clean)], Array.from({ length: 120 }, (_, i) => i * 41 % 256));
});

test('a shape counts as ours by its type and colour together', () => {
  const [[shape]] = encode([1, 2, 3]);
  assert.ok(isOurs(shape)); assert.ok(isOurs({ ...shape, x: 1000 }));
  for (const other of [{}, { type: shape.type }, { ...shape, type: 'TEXT_BOX' }, { ...shape, fill: '#eeeeee' }]) assert.equal(isOurs(other), false);
});
