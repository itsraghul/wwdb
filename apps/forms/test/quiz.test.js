// The quiz format on its own, without Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encode, decode, isOurs, NONE } from '../../../src/codecs/quiz.js';

const clone = quiz => structuredClone(quiz);

test('quiz round trips, whatever order the answers come back in', () => {
  for (const size of [0, 1, 2, 7, 8, 20, 100, 129, 157, 222]) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), quiz = encode(b);
    assert.equal(quiz.length, size, 'one question per byte');
    assert.deepEqual(decode(quiz), b);
    assert.deepEqual(decode(quiz.map(q => ({ ...q, correct: [...q.correct].reverse() }))), b);
  }
  const every = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual(decode(encode(every)), every);
});

test('quiz output is unchanged, so saved quizzes stay readable', () => {
  assert.deepEqual(encode(Uint8Array.of(0b10000001, 0, 0b01000000)), [
    { title: '1. Which of these belong in a database?', options: ['Customers', 'Chess moves', 'Regret', 'Pixel art', 'Soup', 'Playlists', 'Meetings', 'A deck of cards', 'None of the above'], points: 1, correct: ['Customers', 'A deck of cards'] },
    { title: '2. Which of these have you blamed for lost data?', options: ['The intern', 'The cloud', 'Mercury', 'A cat', 'DNS', 'The weather', 'Fridays', 'Yourself', 'None of the above'], points: 1, correct: ['None of the above'] },
    { title: '3. Which of these count as a backup?', options: ['A screenshot', 'A good memory', 'A second tab', 'Hope', 'A printout', 'The bin', 'A sticky note', 'A quiz', 'None of the above'], points: 5, correct: ['A good memory'] },
  ]);
  // A digest of eight questions, which covers every wording once and the first one twice.
  const words = JSON.stringify(encode(new TextEncoder().encode('Asha 123')));
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(words)).then(d => assert.equal(Buffer.from(d).toString('hex').slice(0, 24), 'bc245b2f03d2550b4a2b0235'));
});

test('every question can be sent to Google: an answer is always marked, and no two options look the same', () => {
  const [zeros, ones] = [0, 255].map(b => encode(new Uint8Array(300).fill(b)));
  for (const quiz of [zeros, ones]) for (const q of quiz) {
    assert.ok(q.correct.length && q.correct.every(c => q.options.includes(c)));
    assert.equal(new Set(q.options.map(o => o.trim().toLowerCase())).size, 9);
    for (const text of [q.title, ...q.options]) assert.match(text, /^[\w][\w .?]*[\w.?]$/, 'nothing Google could trim or rewrite');
  }
  const plain = quiz => quiz.map(({ correct, ...rest }) => rest);
  assert.deepEqual(plain(zeros), plain(ones), 'titles, options and points say nothing about the data');
  assert.equal(new Set(zeros.map(q => q.title)).size, 300);
});

test('quiz refuses anything it did not write', () => {
  const bytes = Uint8Array.from({ length: 20 }, (_, i) => i * 13 % 256), clean = encode(bytes);
  const cases = {
    'moved': q => { [q[3], q[4]] = [q[4], q[3]]; },
    'swapped with the one seven later, which has the same options': q => { [q[2], q[9]] = [q[9], q[2]]; },
    'first removed': q => { q.shift(); },
    'one removed from the middle': q => { q.splice(9, 1); },
    'last removed': q => { q.pop(); },
    'copied': q => { q.splice(5, 0, q[5]); },
    'one more at the end': q => { q.push(encode(new Uint8Array(21)).at(-1)); },
    'retitled': q => { q[5].title += '!'; },
    'no title': q => { delete q[5].title; },
    'option renamed': q => { q[5].options[2] = 'Cheese'; },
    'option removed': q => { q[5].options.pop(); },
    'options reordered': q => { q[5].options.reverse(); },
    'points changed': q => { q[5].points = 2; },
    'no points': q => { delete q[5].points; },
    'no answer': q => { q[5].correct = []; },
    'answers gone': q => { delete q[5].correct; },
    'an unknown answer': q => { q[5].correct = ['Cheese']; },
    'an answer twice': q => { q[5].correct = [q[5].options[0], q[5].options[0]]; },
    'none of the above, and also one of them': q => { q[5].correct = [NONE, q[5].options[0]]; },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    const quiz = clone(clean);
    assert.throws(() => decode(hurt(quiz) ?? quiz), Error, what);
  }
  assert.deepEqual(decode(clean), bytes);
});

test('a question stays recognisable until both its title and its options are rewritten', () => {
  const [, q] = encode([1, 2, 3]);
  assert.ok(isOurs(q)); assert.ok(isOurs({ ...q, title: 'Mine' })); assert.ok(isOurs({ ...q, options: [] })); assert.ok(isOurs({ ...q, title: q.title.replace('2.', '99.') }));
  for (const other of [{ title: 'Mine', options: ['A', 'B'] }, { title: 'Mine' }, {}, { title: 'Mine', options: q.options.slice(1) }]) assert.equal(isOurs(other), false);
});
