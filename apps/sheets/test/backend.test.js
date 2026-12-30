import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { SheetsBackend } from '../src/sheets-backend.js';
import { toPixels, fromPixels } from '../../../src/codecs/pixels.js';
import { fakeGoogle } from './fake-google.js';
import { sheetsSim } from '../../../sim/sheets.js';
import { virtualClock } from '../../../sim/kit.js';

const make = (g, more = {}) => new SheetsBackend({ getToken: () => 'token', fetch: g.fetch, wait: async () => {}, ...more });
const sheets = g => [...g.files.values()][0].sheets;

test('pixels round trip at every small size', () => {
  for (let n = 0; n < 400; n++) { const b = new Uint8Array(randomBytes(n)); assert.deepEqual(fromPixels(toPixels(b).cells), b); }
});
test('every byte value survives as a rounded 32-bit decimal', () => {
  for (let b = 0; b < 256; b++) assert.equal(Math.round(Math.fround(b / 255) * 255), b);
});
test('a fresh browser restores everything with the passphrase', async () => {
  const g = fakeGoogle(), a = make(g);
  await a.connect('passphrase');
  await a.put('cus_1', { name: 'Asha 😀', mrr: 49 });
  await a.put('empty', '');
  await a.put('big', 'x'.repeat(3900));
  const b = make(g);
  await b.connect('passphrase');
  assert.deepEqual(await b.get('cus_1'), { name: 'Asha 😀', mrr: 49 });
  assert.equal(await b.get('empty'), '');
  assert.equal((await b.get('big')).length, 3900);
  assert.equal(await b.get('nope'), undefined);
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['big', 'cus_1', 'empty']);
  assert.equal(g.files.size, 1);
});
test('updates replace, deletes remove', async () => {
  const g = fakeGoogle(), a = make(g);
  await a.connect('passphrase');
  await a.put('k', 1); await a.put('k', 2);
  assert.equal(await a.get('k'), 2);
  assert.equal(sheets(g).length, 2);
  assert.equal(await a.delete('k'), true);
  assert.equal(await a.delete('k'), false);
  assert.deepEqual(await a.list(), []);
});
test('wrong passphrase fails and changes nothing', async () => {
  const g = fakeGoogle(), a = make(g);
  await a.connect('passphrase');
  const before = structuredClone(sheets(g));
  await assert.rejects(make(g).connect('nope'), { code: 'passphrase' });
  assert.deepEqual(sheets(g), before);
});
test('a recoloured cell, a swapped tab and a missing cover are all caught', async () => {
  const g = fakeGoogle(), a = make(g);
  await a.connect('passphrase');
  await a.put('a', 'one'); await a.put('b', 'two');
  const [, x, y] = sheets(g);
  [x.cells, y.cells] = [y.cells, x.cells];
  await assert.rejects(a.get('a'), { code: 'damaged' });
  [x.cells, y.cells] = [y.cells, x.cells];
  x.cells[2][1] = { red: 1 };
  await assert.rejects(a.get('a'), { code: 'damaged' });
  const rows = await a.list();
  assert.equal(rows.filter(r => r.error).length, 1);
  assert.equal(rows.find(r => r.key === 'b').value, 'two');
  assert.equal(await a.forget(rows.find(r => r.error).title), true);
  assert.equal(await a.forget('cover (do not delete)'), false);
  assert.deepEqual((await a.list()).map(r => r.key), ['b']);
  sheets(g).splice(sheets(g).findIndex(t => /^cover/.test(t.title)), 1);
  await assert.rejects(make(g).connect('passphrase'), { code: 'damaged' });
});
test('a busy Google is retried, a dropped write is not', async () => {
  const g = fakeGoogle(), a = make(g);
  await a.connect('passphrase');
  g.fail(429, 503);
  await a.put('k', 1);
  assert.equal(await a.get('k'), 1);
  const calls = g.log.length;
  g.fail('drop');
  await assert.rejects(a.get('k'), { code: 'network' });
  assert.equal(g.log.length, calls + 1);
  g.fail(429, 429, 429, 429, 429, 429);
  await assert.rejects(a.get('k'), { code: 'limit' });
});
for (const existing of [false, true]) test(`two windows saving at once: the slower one is told (existing record: ${existing})`, async () => {
  const g = fakeGoogle(), a = make(g);
  let barge = null;
  const b = new SheetsBackend({ getToken: () => 't', fetch: async (u, o) => {
    if (barge && String(u).endsWith(':batchUpdate')) { const go = barge; barge = null; await go(); }
    return g.fetch(u, o);
  } });
  await a.connect('passphrase'); await b.connect('passphrase');
  if (existing) await a.put('k', 'old');
  barge = () => a.put('k', 'from a'); // a saves after b has looked but before b writes
  await assert.rejects(b.put('k', 'from b'), { code: 'conflict' });
  assert.equal(await b.get('k'), 'from a');
});
test('two windows setting up at once agree on one spreadsheet', async () => {
  const s = sheetsSim({ clock: virtualClock() }), wired = f => new SheetsBackend({ getToken: () => s.token, fetch: f, wait: s.clock.sleep, now: s.clock.now });
  const a = wired(s.fetch);
  let barge = () => a.connect('passphrase');
  const b = wired(async (u, o) => {
    if (barge && o.method === 'POST' && /drive/.test(u)) { const go = barge; barge = null; await go(); }
    return s.fetch(u, o);
  });
  await b.connect('passphrase');
  await b.put('k', 'from b');
  assert.equal(await a.get('k'), 'from b');
  const c = wired(s.fetch);
  await c.connect('passphrase');
  assert.equal(await c.get('k'), 'from b');
});
const real = (s, more = {}) => new SheetsBackend({ getToken: () => s.token, fetch: s.fetch, wait: s.clock.sleep, now: s.clock.now, ...more });
test('a window left open after an erase stops, instead of using the binned spreadsheet', async () => {
  const s = sheetsSim({ clock: virtualClock() }), a = real(s), b = real(s);
  await a.connect('passphrase'); await b.connect('passphrase');
  await a.put('k', 1);
  await a.erase();
  for (const job of [() => b.get('k'), () => b.put('k', 2), () => b.list(), () => b.delete('k'), () => b.erase()]) await assert.rejects(job(), { code: 'conflict' });
  await a.connect('passphrase');
  // The erase lands between the check and the save.
  let barge = () => a.erase();
  const c = real(s, { fetch: async (u, o) => { if (barge && String(u).endsWith(':batchUpdate')) { const go = barge; barge = null; await go(); } return s.fetch(u, o); } });
  await c.connect('passphrase');
  await assert.rejects(c.put('k', 3), { code: 'conflict', message: /it is lost/ });
  await a.connect('passphrase');
  await assert.rejects(a.connect('wrong').then(() => a.put('k', 1)), { code: 'passphrase' });
  await assert.rejects(a.put('k', 1), { code: 'locked' });
});
test('two databases are reported, never guessed between', async () => {
  const s = sheetsSim({ clock: virtualClock() }), a = real(s);
  await a.connect('passphrase'); await a.put('k', 'old');
  const first = a.id;
  await a.erase(); await a.connect('passphrase'); await a.put('k', 'new');
  s.state.files.find(f => f.id === first).trashed = false; // restored from the bin by hand
  await assert.rejects(real(s).connect('passphrase'), e => e.code === 'conflict' && e.message.includes(first) && e.message.includes(a.id));
});
test("the user's own tabs are never deleted", async () => {
  const s = sheetsSim({ clock: virtualClock() }), a = real(s);
  await a.connect('passphrase');
  const file = s.state.files.find(f => f.id === a.id);
  file.sheets = [{ ...structuredClone(file.sheets[0]), sheetId: 5, title: 'My notes' }];
  const b = real(s);
  await b.connect('passphrase'); await b.put('k', 1);
  assert.ok(file.sheets.some(t => t.title === 'My notes') || s.state.files.find(f => f.id === a.id).sheets.some(t => t.title === 'My notes'));
  assert.equal(await b.get('k'), 1);
});
test('starting again helps only when the cover is missing or unreadable', async () => {
  const s = sheetsSim({ clock: virtualClock() }), a = real(s);
  await a.connect('passphrase'); await a.put('k', 1);
  await assert.rejects(real(s).startOver('passphrase'), { code: 'conflict' });
  const file = s.state.files.find(f => f.id === a.id);
  file.sheets = file.sheets.filter(t => !/^cover/.test(t.title));
  const recovers = async id => {
    const b = real(s);
    await assert.rejects(b.connect('passphrase'), e => e.startOver === true);
    await b.startOver('new pass');
    assert.deepEqual(await b.list(), []);
    assert.ok(s.state.files.find(f => f.id === id).trashed);
    return b.id;
  };
  const next = await recovers(file.id);
  s.state.files.find(f => f.id === next).sheets.find(t => /^cover/.test(t.title)).cells[0][0] = '#000000'; // the length
  await recovers(next);
});
test('a long run of saves waits out the rate limit instead of failing', async () => {
  const s = sheetsSim({ clock: virtualClock() }), waits = [];
  const a = new SheetsBackend({ getToken: () => s.token, fetch: s.fetch, wait: s.clock.sleep, now: s.clock.now, onWait: ms => waits.push(ms) });
  await a.connect('passphrase');
  for (let i = 0; i < 70; i++) await a.put('k', i);
  assert.equal(await a.get('k'), 69);
  assert.ok(waits.length && waits.every(ms => ms >= 60_000));
});
test('limits hold, and an interrupted first setup recovers', async () => {
  const g = fakeGoogle();
  let now = Date.UTC(2026, 11, 29);
  const a = make(g, { now: () => now }), save = key => { now += 86_400_000; return a.put(key, 'x'.repeat(4000)); };
  await a.connect('passphrase');
  await assert.rejects(a.put('k', 'x'.repeat(5000)), { code: 'limit' });
  for (let i = 0; i < 15; i++) await save('r' + i);
  await assert.rejects((async () => { await save('r15'); await save('r16'); })(), { code: 'limit', message: /database is full/ });
  const h = fakeGoogle();
  await h.fetch('https://www.googleapis.com/drive/v3/files', { method: 'POST', body: '{}' });
  const c = make(h);
  await c.connect('passphrase'); await c.put('k', 1);
  assert.equal(await c.get('k'), 1);
});
test('the daily cap stops a save before anything is sent, and resets the next day', async () => {
  const g = fakeGoogle();
  let now = Date.UTC(2026, 11, 29, 12), saved = null;
  const a = make(g, { now: () => now, usage: { get: () => saved, set: v => { saved = v; } } });
  await a.connect('passphrase');
  await a.put('k', 'x'.repeat(4000));
  const calls = g.log.length;
  await assert.rejects(a.put('j', 'x'.repeat(200)), { code: 'limit', message: /daily limit/ });
  assert.equal(g.log.length, calls);
  now += 86_400_000;
  await a.put('j', 'x'.repeat(200));
  assert.deepEqual(Object.keys(saved).sort(), ['bytes', 'day']);
});
test('nothing readable reaches Google', async () => {
  const g = fakeGoogle(), a = make(g);
  let sent = '';
  const b = new SheetsBackend({ getToken: () => 't', fetch: (u, o) => { sent += u + (o.body ?? ''); return g.fetch(u, o); } });
  await b.connect('hunter2 passphrase');
  await b.put('secret-key', 'Asha Raman');
  for (const w of ['hunter2', 'secret-key', 'Asha']) assert.ok(!sent.includes(w));
});
