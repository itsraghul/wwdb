// The dates format on its own, without Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { encode, decode, isOurs } from '../../../src/codecs/dates.js';
import { checkFormat } from '../../../src/checks.js';

const day = s => Date.parse(s);

test('dates pass the checks for every format', async () => { assert.ok(await checkFormat({ encode, decode }) > 250); });

test('dates round trip, leading zeros and nothing at all included', () => {
  for (const size of [0, 1, 5, 6, 7, 11, 12, 13, 20, 157, 285, 800]) for (const fill of [0, 255, 0x80, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), folders = encode(b);
    assert.equal(folders.length, Math.floor(size / 6) + 1);
    assert.deepEqual(decode(folders), b);
  }
  // Google may word the same moment differently.
  const b = new Uint8Array(randomBytes(40));
  assert.deepEqual(decode(encode(b).map(f => ({ ...f, created: f.created.replace('.000Z', 'Z'), modified: f.modified.replace('.000Z', '+00:00') }))), b);
});

test('dates output is unchanged, so saved folders stay readable', () => {
  assert.deepEqual(encode(Uint8Array.of(0, 0, 0, 255, 255, 255, 1, 2, 3)), [
    { name: 'New folder (1)', created: '2008-01-01T00:00:00.000Z', modified: '2017-07-14T04:20:15.000Z' },
    { name: 'New folder (2)', created: '2008-01-01T18:20:51.000Z', modified: '2018-11-11T15:10:56.000Z' },
  ]);
  // The digest comes from a second version of the format, written in Python.
  const all = encode(Uint8Array.from({ length: 256 }, (_, i) => i));
  assert.equal(createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 24), 'cca99c756bf86a7804f0ea85');
});

test('every date is a whole second in the past, and nothing is modified before it was created', () => {
  for (const fill of [0, 255]) for (const { created, modified } of encode(new Uint8Array(900).fill(fill))) {
    assert.ok(created.endsWith('.000Z') && modified.endsWith('.000Z'));
    assert.ok(day('2008-01-01') <= day(created) && day(created) < day('2016-08-01'), created);
    assert.ok(day('2017-01-01') <= day(modified) && day(modified) < day('2025-08-01'), modified);
  }
  const names = fill => encode(new Uint8Array(100).fill(fill)).map(f => f.name);
  assert.deepEqual(names(0), names(255), 'names say nothing about the data');
});

test('dates refuse anything they did not write', () => {
  const bytes = Uint8Array.from({ length: 40 }, (_, i) => i * 13 % 256), clean = encode(bytes), now = '2026-12-29T12:00:00.000Z';
  const cases = {
    'moved': f => { [f[3], f[4]] = [f[4], f[3]]; },
    'first removed': f => { f.shift(); },
    'one removed from the middle': f => { f.splice(3, 1); },
    'last removed': f => { f.pop(); },
    'all removed': f => { f.length = 0; },
    'copied': f => { f.splice(5, 0, f[5]); },
    'one more at the end': f => { f.push(encode(new Uint8Array(42)).at(-1)); },
    'renamed': f => { f[2].name = 'Taxes'; },
    'no name': f => { delete f[2].name; },
    'renamed and back, so Google changed its date': f => { f[2].modified = now; },
    'created today': f => { f[2].created = now; },
    'before the first day': f => { f[2].created = '2007-12-31T23:59:59.000Z'; },
    'not a whole second': f => { f[2].modified = f[2].modified.replace('.000', '.001'); },
    'no date': f => { delete f[2].modified; },
    'not a date': f => { f[2].created = 'yesterday'; },
    'a year later': f => { f[2].modified = new Date(Date.parse(f[2].modified) + 366 * 86_400_000).toISOString(); },
    'the end mark overwritten': f => { f.at(-1).modified = new Date(Date.parse(f.at(-1).modified) + 1000).toISOString(); },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    const folders = structuredClone(clean);
    hurt(folders);
    assert.throws(() => decode(folders), Error, what);
  }
  // Any two folders that swapped names, or only one of their dates, and any end cut off.
  const long = encode(new Uint8Array(300));
  for (let i = 0; i < long.length; i++) for (let j = 0; j < i; j++) {
    const names = structuredClone(long);
    [names[i].created, names[i].modified, names[j].created, names[j].modified] = [long[j].created, long[j].modified, long[i].created, long[i].modified];
    assert.throws(() => decode(names), Error, `${i} and ${j}`);
  }
  for (let n = 0; n < long.length; n++) assert.throws(() => decode(long.slice(0, n)), Error, `only ${n}`);
  assert.deepEqual(decode(clean), bytes);
});

test('a folder stays recognisable until both its name and its dates are changed', () => {
  const [, f] = encode(new Uint8Array(20));
  assert.ok(isOurs(f)); assert.ok(isOurs({ ...f, name: 'Taxes' })); assert.ok(isOurs({ ...f, created: '2026-12-29T12:00:00.123Z' }));
  for (const other of [{ name: 'Taxes', created: '2026-12-29T12:00:00.123Z' }, { name: 'Taxes', created: '2014-05-05T12:00:00.123Z' }, { name: 'New folder' }, {}]) assert.equal(isOurs(other), false);
});
