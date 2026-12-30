import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DISGUISES, FILES, openDemo, pretendPlatform, wait } from '../disguises.js';
import { FORMATS, SAMPLES } from '../../wwdb/try-it.js';
import { Raid } from '../../../src/raid.js';

const demo = await openDemo();
const texts = [...SAMPLES, '', 'x', 'é'.repeat(60)];

test('every format has a disguise', () => assert.deepEqual(Object.keys(DISGUISES).sort(), Object.keys(FORMATS).sort()));

for (const [format, { meddle, words }] of Object.entries(DISGUISES)) test(`${format}: reads back, and one touched piece is always refused`, async () => {
  for (let round = 0; round < 3; round++) for (const text of texts) {
    const data = demo.hide(format, await demo.lock(text)), before = JSON.stringify(data);
    assert.equal(await demo.find(format, data), text);
    assert.ok(words(data).length > 0);
    const touched = meddle(data);
    assert.match(touched.said, /^Someone /);
    assert.notEqual(JSON.stringify(touched.data), before);
    assert.equal(JSON.stringify(data), before, 'the original stays as it was, so it can be put back');
    await assert.rejects(demo.find(format, touched.data));
  }
});

test('waits are counted from the daily limit', () => {
  const now = Date.UTC(2026, 11, 30), [message, selfie, film] = FILES;
  assert.equal(wait(message.bytes, 4096, now).start, null);
  assert.equal(wait(selfie.bytes, 400, now).start, '2005');
  assert.match(wait(film.bytes, 400, now).start, /^3\d,\d00 BC$/);
});

test('the plugs: any two of three pieces rebuild the customer, one does not', async () => {
  const sockets = ['l', 't', 'c'].map(code => ({ code, name: code, limits: { recordBytes: 4096 }, store: pretendPlatform(), out: false }));
  const raid = new Raid({ platforms: () => sockets.map(s => ({ ...s, db: s.out ? null : s.store })) });
  await raid.put('customer', 'Asha', { mode: 'parity', on: ['l', 't', 'c'] });
  for (const s of sockets) { s.out = true; assert.equal((await raid.get('customer')).value, 'Asha'); s.out = false; }
  sockets[0].out = sockets[1].out = true;
  await assert.rejects(raid.get('customer'));
});

test('every GitHub and npm link goes to the address in package.json', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8'), { name, repository } = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  const links = [...html.matchAll(/href="(https:\/\/github\.com[^"]*)"/g)].map(m => m[1]), address = repository.url.replace(/^git\+|\.git$/g, '');
  assert.equal(links.length, 3);
  assert.deepEqual(new Set(links), new Set([address]));
  assert.ok(html.includes(`npm install ${name}<`));
  assert.deepEqual([...html.matchAll(/href="(https:\/\/www\.npmjs\.com[^"]*)"/g)].map(m => m[1]), Array(2).fill(`https://www.npmjs.com/package/${name}`));
});
