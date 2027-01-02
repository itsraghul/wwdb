// The chores format on its own, without Todoist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { encode, decode, choresFor, numberOf } from '../../../src/codecs/chores.js';
import { checkFormat } from '../../../src/checks.js';

test('chores round trip, three bytes each', async () => {
  for (const size of [0, 1, 2, 3, 4, 5, 20, 100, 129, 300]) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), chores = encode(b);
    assert.deepEqual(decode(chores), b);
    assert.equal(chores.length, choresFor(size));
  }
  assert.equal(choresFor(129), 44);
  assert.ok(await checkFormat({ encode, decode, maxBytes: 300 }) > 250);
  assert.throws(() => encode(new Uint8Array(65536)), /Too many/);
});

test('chores output is unchanged, so saved records stay readable', () => {
  assert.deepEqual(encode(Uint8Array.of(1, 2, 3, 255)), [
    { content: 'Buy milk (chore 1)', due: '2030-01-01T04:16:00', priority: 2 },
    { content: 'Apologise to the plant (chore 2)', due: '2030-01-23T22:23:00', priority: 4 },
  ]);
  // A digest of 20 chores, which covers every wording once and the first ones twice.
  assert.equal(createHash('sha256').update(JSON.stringify(encode(Uint8Array.from({ length: 58 }, (_, i) => i * 37 % 256)))).digest('hex').slice(0, 24), '7a1f0ae6c31c2ac4fefb1d78');
});

test('every due time is a real minute between 2030 and the end of 2037, and the words say nothing about the data', () => {
  const all = Array.from({ length: 300 }, () => encode(randomBytes(40))).flat();
  for (const { due, priority } of all) {
    assert.match(due, /^203[0-7]-\d\d-\d\dT\d\d:\d\d:00$/);
    assert.ok(priority >= 1 && priority <= 4);
  }
  assert.equal(new Set(all.map(c => c.priority)).size, 4);
  const [, last] = encode(new Uint8Array(4).fill(255));
  assert.deepEqual([last.due, last.priority], ['2037-12-22T17:03:00', 4], 'the latest there can be, before January 2038');
  assert.deepEqual(encode(new Uint8Array(60)).map(c => c.content), encode(new Uint8Array(60).fill(255)).map(c => c.content));
  assert.ok(encode(new Uint8Array(3000)).every(c => c.content.length < 60 && /^[A-Z][a-z ]+ \(chore \d+\)$/.test(c.content)), 'nothing Todoist could read as a label, a date or markdown');
});

test('chores refuse anything they did not write', () => {
  const bytes = Uint8Array.from({ length: 20 }, (_, i) => i * 13 % 256), clean = encode(bytes);
  const cases = {
    'moved': c => { [c[3], c[4]] = [c[4], c[3]]; },
    'first removed': c => { c.shift(); },
    'one removed from the middle': c => { c.splice(3, 1); },
    'last removed': c => { c.pop(); },
    'all removed': c => { c.length = 0; },
    'copied': c => { c.splice(3, 0, c[3]); },
    'one more at the end': c => { c.push(encode(new Uint8Array(23)).at(-1)); },
    'reworded': c => { c[2].content = 'Buy oat milk (chore 3)'; },
    'no words': c => { delete c[2].content; },
    'no due time': c => { c[2].due = null; },
    'a whole day': c => { c[2].due = '2031-03-14'; },
    'an odd second': c => { c[2].due = '2031-03-14T03:47:01'; },
    'a time zone': c => { c[2].due += 'Z'; },
    'a day that does not exist': c => { c[2].due = '2031-02-30T03:47:00'; },
    'too early': c => { c[2].due = '2029-12-31T23:59:00'; },
    'too late': c => { c[2].due = '2037-12-22T17:04:00'; },
    'no priority': c => { delete c[2].priority; },
    'an unknown priority': c => { c[2].priority = 5; },
    'the unused bytes changed': c => { c.at(-1).priority = c.at(-1).priority % 4 + 1; },
    'the length changed': c => { c[0].due = '2031-03-14T03:47:00'; },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    const chores = structuredClone(clean);
    hurt(chores);
    assert.throws(() => decode(chores), Error, what);
  }
  assert.deepEqual(decode(clean), bytes);
});

test('a chore is recognised by its words', () => {
  assert.equal(numberOf('Buy milk (chore 17)'), 17);
  assert.equal(numberOf('Buy milk (chore 2)'), 2, 'any number, so one that was moved is still ours');
  for (const other of ['Buy milk', 'Buy oat milk (chore 1)', 'Buy milk (chore 0)', 'Buy milk (chore 1) today', '', undefined]) assert.equal(numberOf(other), 0);
});
