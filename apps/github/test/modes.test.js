// The file permission format on its own, without GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encode, decode, isOurs, MAX_BYTES, RUN, PLAIN } from '../../../src/codecs/modes.js';
import { checkFormat } from '../../../src/checks.js';

test('modes round trip, zeros at the front and nothing at all included', async () => {
  for (const size of [0, 1, 2, 7, 29, 129, 229, 300, MAX_BYTES]) for (const fill of [0, 255, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), files = encode(b);
    assert.equal(files.length, (size + 4) * 8, 'one file a bit, and 32 more');
    assert.deepEqual(decode(JSON.parse(JSON.stringify(files))), b);
  }
  assert.ok(await checkFormat({ encode, decode, maxBytes: MAX_BYTES }) > 256);
  assert.throws(() => encode(new Uint8Array(MAX_BYTES + 1)), /holds up to/);
});

test('modes output is unchanged, so saved folders stay readable', async () => {
  const files = encode(Uint8Array.of(0b10100000)), run = files.flatMap((f, i) => f.mode === RUN ? [i + 1] : []);
  assert.deepEqual(files.slice(14, 19), [{ path: '0015-ask-dave.sh', mode: PLAIN }, { path: '0016-friday.sh', mode: RUN }, { path: '0017-backup.sh', mode: RUN }, { path: '0018-deploy.sh', mode: PLAIN }, { path: '0019-fix-deploy.sh', mode: RUN }]);
  assert.deepEqual(run.filter(n => n <= 24), [16, 17, 19]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(encode(new TextEncoder().encode('Asha 123')))));
  assert.equal(Buffer.from(digest).toString('hex').slice(0, 24), 'c28ba28fad338509fc106522');
});

test('names say nothing about the data, sort in order and are safe in any folder', () => {
  const names = b => encode(b).map(f => f.path), a = names(new Uint8Array(MAX_BYTES)), b = names(new Uint8Array(randomBytes(MAX_BYTES)));
  assert.deepEqual(a, b);
  assert.deepEqual([...a].sort(), a);
  assert.equal(new Set(a).size, a.length);
  for (const name of a) assert.ok(/^\d{4}-[a-z0-9-]+\.sh$/.test(name) && isOurs(name), name);
  for (const other of ['', 'README.md', '0001-deploy.sh', '0000-backup.sh', '0001-backup.sh.txt', '1-backup.sh', '00001-backup.sh', '-backup.sh', ' 0001-backup.sh']) assert.equal(isOurs(other), false, other);
});

test('every single change to a folder is refused', () => {
  const bytes = Uint8Array.from({ length: 20 }, (_, i) => i * 13 % 256), clean = encode(bytes), flip = f => ({ ...f, mode: f.mode === RUN ? PLAIN : RUN });
  for (let i = 0; i < clean.length; i++) {
    assert.throws(() => decode(clean.with(i, flip(clean[i]))), /permission|number of files/, `file ${i + 1} changed`);
    assert.throws(() => decode(clean.toSpliced(i, 1)), Error, `file ${i + 1} removed`);
    assert.throws(() => decode(clean.slice(0, i)), Error, `cut after ${i}`);
    const next = clean[i + 1];
    if (next) assert.throws(() => decode(clean.with(i, next).with(i + 1, clean[i])), Error, `file ${i + 1} moved`);
    // Two files that swapped names.
    if (next && next.mode !== clean[i].mode) assert.throws(() => decode(clean.with(i, flip(clean[i])).with(i + 1, flip(next))), Error, `file ${i + 1} swapped`);
  }
  const cases = {
    'one more': [...clean, { path: 'README.md', mode: PLAIN }],
    'eight more': encode(new Uint8Array(21)).map((f, i) => clean[i] ?? f),
    'renamed': clean.with(3, { ...clean[3], path: 'mine.sh' }),
    'a link': clean.with(3, { ...clean[3], mode: '120000' }),
    'no mode': clean.with(3, { path: clean[3].path }),
    'in another order': [...clean].reverse(),
    'empty': [], 'not a list': null,
  };
  for (const [what, files] of Object.entries(cases)) assert.throws(() => decode(files), Error, what);
  assert.deepEqual(decode(clean), bytes);
});
