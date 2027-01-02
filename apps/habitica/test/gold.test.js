import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, isOurs } from '../../../src/codecs/gold.js';
import { checkFormat } from '../../../src/checks.js';

const random = n => crypto.getRandomValues(new Uint8Array(n));

test('keeps every promise a format makes', async () => {
  assert.ok(await checkFormat({ encode, decode }) > 250);
  for (let n = 0; n < 40; n++) for (const bytes of [random(n), new Uint8Array(n), new Uint8Array(n).fill(255)]) assert.deepEqual(decode(encode(bytes)), bytes);
});

test('what it makes never changes, because saved records depend on it', () => {
  assert.deepEqual(encode(new Uint8Array(0)), [{ text: 'One nap', price: 2 ** 48 }]);
  assert.deepEqual(encode(Uint8Array.of(0, 0, 0, 0, 0, 7, 1, 2)), [{ text: 'One nap', price: 7 }, { text: '2 biscuits', price: 3 * 2 ** 48 + 258 }]);
  assert.equal(encode(random(6 * 24))[23].text, '24 naps');
});

test('six bytes a reward, in whole prices that JSON and a double keep exactly', () => {
  assert.equal(encode(random(100 + 29)).length, 22);
  assert.equal(encode(random(128 + 29)).length, 27);
  const prices = encode(new Uint8Array(157).fill(255)).map(r => r.price);
  assert.ok(prices.every(p => Number.isSafeInteger(p) && p < 2 ** 51));
  assert.ok(encode(new Uint8Array(12).fill(255)).at(-1).price > 2 ** 50);
});

test('texts say nothing about the data', () => {
  assert.deepEqual(encode(random(157)).map(r => r.text), encode(new Uint8Array(157)).map(r => r.text));
  const texts = encode(new Uint8Array(1200)).map(r => r.text);
  assert.equal(new Set(texts).size, texts.length);
  assert.ok(texts.every(isOurs));
  for (const other of ['Ice cream', '1 naps', '2 naps', '02 biscuits', '2 biscuits ', '0 naps', '', undefined, null]) assert.equal(isOurs(other), false, String(other));
});

test('anything moved, removed, added, renamed or cut short is noticed', () => {
  const clean = encode(random(29));
  const cases = {
    'nothing left': () => [], 'first removed': r => r.slice(1), 'last removed': r => r.slice(0, -1), 'middle removed': r => r.toSpliced(2, 1),
    swapped: r => r.with(0, r[1]).with(1, r[0]), 'prices swapped with the last': r => r.with(0, { ...r[0], price: r[4].price }).with(4, { ...r[4], price: r[0].price }),
    'one twice': r => r.toSpliced(1, 0, r[1]), 'one added at the end': r => [...r, { text: '6 hot baths', price: 20 }],
    renamed: r => r.with(1, { ...r[1], text: 'Two biscuits' }),
  };
  for (const price of [-1, 0.5, NaN, null, undefined, '5', 2 ** 48, 2 ** 53, Infinity]) cases[`a price of ${price}`] = r => r.with(1, { ...r[1], price });
  for (const price of [0, 2 ** 48 - 1, 2 ** 48, 2 * 2 ** 48 + 256, 8 * 2 ** 48]) cases[`a last price of ${price}`] = r => r.with(4, { ...r[4], price });
  for (const [what, hurt] of Object.entries(cases)) assert.throws(() => decode(hurt(clean)), /reward/i, what);
});
