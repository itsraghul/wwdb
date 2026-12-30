import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeShelf, ShelfBackend } from './fake-shelf.js';
import { openVault } from '../src/vault.js';

const make = (s, more = {}) => new ShelfBackend({ getToken: () => 'token', fetch: s.fetch, wait: async () => {}, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const records = s => s.boxes.filter(b => /^WWDB [0-9a-f]{24}-/.test(b.name));
// Runs `job` once, just before the first request that matches.
const barge = (s, pattern, job) => { s.onRequest = async (entry, body) => { if (pattern(entry, body)) { s.onRequest = null; await job(); } }; };
const isCommit = (e, b) => e.startsWith('PUT') && !/writing/.test(b.name);

test('a fresh browser restores everything, updates replace and deletes remove', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('cus_1', { name: 'Asha 😀', mrr: 49 }); await a.put('empty', ''); await a.put('n', null);
  await a.put('cus_1', { name: 'Asha', mrr: 59 });
  const b = await open(s);
  assert.deepEqual(await b.get('cus_1'), { name: 'Asha', mrr: 59 });
  assert.equal(await b.get('empty'), ''); assert.equal(await b.get('n'), null); assert.equal(await b.get('nope'), undefined);
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['cus_1', 'empty', 'n']);
  assert.equal(records(s).length, 3);
  assert.equal(await b.delete('cus_1'), true); assert.equal(await b.delete('cus_1'), false);
  assert.deepEqual(await b.erase(), []);
  assert.deepEqual(s.boxes, []);
  await assert.rejects(b.get('n'), { code: 'locked' });
});
test('wrong passphrases, a damaged cover and a missing cover are refused, and nothing changes', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('k', 1);
  const before = structuredClone(s.boxes);
  await assert.rejects(make(s).connect('nope'), { code: 'passphrase' });
  assert.deepEqual(s.boxes, before);
  const cover = s.boxes.find(b => /cover/.test(b.name));
  cover.bytes.pop();
  await assert.rejects(make(s).connect('passphrase'), { code: 'damaged' });
  s.boxes = s.boxes.filter(b => b !== cover);
  await assert.rejects(make(s).connect('passphrase'), { code: 'damaged' });
  assert.equal(s.boxes.length, 1);
});
test('edited, reordered, missing, swapped, renamed and rolled-back pieces are never returned', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('a', 'one'); await a.put('b', 'two');
  const [x, y] = records(s), kept = structuredClone([x, y]);
  const restore = () => { Object.assign(x, structuredClone(kept[0])); Object.assign(y, structuredClone(kept[1])); };
  const breaks = {
    edited: () => { x.bytes[20] ^= 1; }, version: () => { x.bytes[0] = 2; },
    reordered: () => { const i = x.bytes.findIndex((b, i) => b !== x.bytes[i + 1]); [x.bytes[i], x.bytes[i + 1]] = [x.bytes[i + 1], x.bytes[i]]; },
    missing: () => { x.bytes.pop(); }, extra: () => { x.bytes.push(0); }, empty: () => { x.bytes = []; },
    swapped: () => { [x.bytes, y.bytes] = [y.bytes, x.bytes]; },
    'renumbered to look newer': () => { x.name = x.name.replace(/-(\d+)-/, (_, n) => `-${+n + 7}-`); },
  };
  for (const [what, hurt] of Object.entries(breaks)) {
    hurt();
    await assert.rejects(a.get('a'), { code: 'damaged' }, what);
    assert.ok((await a.list()).some(r => r.code === 'damaged' && !('value' in r)), what);
    restore();
  }
  assert.equal(await a.get('a'), 'one');
  x.bytes.pop();
  const broken = (await a.list()).find(r => r.error);
  assert.equal(await a.forget(broken.title), true);
  assert.deepEqual((await a.list()).map(r => r.key), ['b']);
});
test('two windows saving at once: the slower one is told, and the record stays readable', async () => {
  const s = fakeShelf(), a = await open(s), b = await open(s);
  await a.put('k', 'old');
  barge(s, isCommit, () => a.put('k', 'from a'));
  await assert.rejects(b.put('k', 'from b'), { code: 'conflict' });
  assert.equal(await b.get('k'), 'from a');
  assert.equal(records(s).length, 1);
});
test('a record replaced by another window while it is being read is read again', async () => {
  const s = fakeShelf(), a = await open(s), b = await open(s);
  await a.put('k', 'old');
  const id = records(s)[0].id;
  barge(s, e => e === `GET ${id}`, () => a.put('k', 'new'));
  assert.equal(await b.get('k'), 'new');
});
test('two windows setting up at once: at most one goes ahead, and nobody loses a record', async () => {
  // Window a starts just before each request that b makes while setting up.
  const probe = fakeShelf(); await open(probe);
  for (let at = 0; at < probe.log.length; at += at > 4 && at < probe.log.length - 6 ? 5 : 1) {
    const s = fakeShelf(), a = make(s), b = make(s);
    let n = 0, first;
    barge(s, () => n++ === at, async () => { first = await a.connect('passphrase').then(() => a.put('from a', 1)).then(() => 'ok', e => e.code); });
    const second = await b.connect('passphrase').then(() => b.put('from b', 2)).then(() => 'ok', e => e.code);
    for (const r of [first, second]) assert.ok(['ok', 'conflict'].includes(r), `at ${at}: ${r}`);
    assert.ok(s.boxes.filter(x => /cover/.test(x.name)).length <= 1);
    const c = make(s);
    await c.connect('passphrase').catch(e => { assert.ok(e.startOver); return c.startOver('passphrase'); });
    if (first === 'ok') assert.equal(await c.get('from a'), 1);
    if (second === 'ok') assert.equal(await c.get('from b'), 2);
  }
  for (let i = 0; i < 5; i++) {
    const s = fakeShelf(), all = [make(s), make(s), make(s)], done = await Promise.allSettled(all.map(x => x.connect('passphrase')));
    assert.ok(done.every(d => d.status === 'fulfilled' || d.reason.code === 'conflict'));
    const working = all.filter((_, i) => done[i].status === 'fulfilled');
    for (const [i, x] of working.entries()) await x.put('k' + i, i);
    if (working.length) { const c = await open(s); for (const i of working.keys()) assert.equal(await c.get('k' + i), i); }
  }
});
test('starting again helps only when the database cannot be opened', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('k', 1);
  await assert.rejects(make(s).startOver('passphrase'), { code: 'conflict', message: /can still be opened/ });
  assert.equal(await a.get('k'), 1);
  const cover = s.boxes.find(b => /cover/.test(b.name)), whole = cover.bytes;
  const recovers = async () => {
    const b = make(s);
    await assert.rejects(b.connect('passphrase'), e => e.startOver === true);
    await b.startOver('new pass');
    assert.deepEqual(await b.list(), []);
    await b.put('k', 2); assert.equal(await b.get('k'), 2);
  };
  cover.bytes = whole.slice(1); await recovers();
  s.boxes = s.boxes.filter(b => !/cover/.test(b.name)); await recovers();
  s.boxes = [{ id: 'x', name: `WWDB writing 0000000a ${Math.floor(Date.now() / 1000).toString(36)}`, bytes: [1] }]; await recovers();
  const [one] = s.boxes.filter(b => /cover/.test(b.name));
  s.boxes = [one, { ...one, id: 'y', name: 'WWDB cover 00000001', bytes: [...one.bytes].reverse() }]; await recovers();
});
test('starting again stops if another window finished setting up meanwhile', async () => {
  for (const slow of [false, true]) {
    const s = fakeShelf(), a = make(s), b = make(s, { wait: async ms => { if (ms >= 60_000 && slow) await finish(); } });
    let go; const paused = new Promise(r => { go = r; });
    let started; const waiting = new Promise(r => { started = r; });
    // Window a stops just before its commit, then finishes when told to.
    s.onRequest = async (e, x) => { if (isCommit(e, x)) { s.onRequest = null; started(); await paused; } };
    const setUp = a.connect('passphrase'), finish = async () => { go(); await setUp; await a.put('k', 1); };
    await waiting;
    await assert.rejects(b.connect('passphrase'), e => e.startOver);
    if (slow) { let n = 0; s.onRequest = e => { if (e.startsWith('DELETE') && !n++) s.failures = [429]; }; } // b waits a minute with its delete
    else { let looks = 0; s.onRequest = async e => { if (e === 'GET ' && ++looks === 2) { s.onRequest = null; await finish(); } }; }
    await assert.rejects(b.startOver('passphrase'), { code: 'conflict', message: /stopped deleting/ });
    s.onRequest = null;
    assert.equal(await a.get('k'), 1);
  }
});
test('a list that lags behind changes never hides a record or leaves two covers', async () => {
  for (const lag of [1, 2, 4, 5, 9]) for (let run = 0; run < 3; run++) {
    const s = fakeShelf(), old = [];
    let now = Date.UTC(2026, 11, 29);
    // Every answer to "list the boxes" is `lag` looks old.
    const late = async (url, o) => {
      const r = await s.fetch(url, o);
      if (o.method && o.method !== 'GET' || !url.endsWith('/')) return r;
      old.push(await r.text());
      return new Response(old[Math.max(0, old.length - 1 - lag)]);
    };
    const a = make(s, { fetch: late, now: () => now });
    let ready = false;
    for (let i = 0; i < 9 && !ready; i++) ready = await a.connect('passphrase').then(() => true, e => { assert.equal(e.code, 'conflict'); now += 60_000; return false; });
    assert.ok(ready, `lag ${lag}`);
    const saved = await a.put('k', 1).then(() => true, e => { assert.ok(e.code); return false; });
    const b = await open(s, { now: () => now });
    assert.equal(s.boxes.filter(x => /cover/.test(x.name)).length, 1, `lag ${lag}`);
    const got = await b.get('k');
    assert.ok(saved ? got === 1 : [1, undefined].includes(got), `lag ${lag}: ${got}`);
    await b.put('k', 2); assert.equal(await b.get('k'), 2);
  }
});
test('leftover covers are tidied without losing the one the records use', async () => {
  const s = fakeShelf(), a = await open(s), t = fakeShelf();
  await open(t);
  const extra = name => ({ id: name, name: `WWDB cover ${name}`, bytes: [...t.boxes[0].bytes] });
  await a.put('k', 1);
  s.boxes.unshift(extra('00000000'));
  await assert.rejects(a.put('k', 2), { code: 'conflict' }); // no saving while it is unclear
  await assert.rejects(make(s).connect('nope'), { code: 'passphrase' });
  assert.equal(s.boxes.length, 3);
  const b = await open(s);
  assert.equal(await b.get('k'), 1);
  assert.equal(s.boxes.length, 2);
  await b.put('k', 2); assert.equal(await a.get('k'), 2);
});
test('the daily cap names the platform', async () => {
  const s = fakeShelf(), now = Date.UTC(2026, 11, 29), a = await open(s, { now: () => now, usage: { get: () => ({ day: '2026-12-29', bytes: 4090 }), set() {} } });
  await assert.rejects(a.put('k', 1), { code: 'limit', message: /go easy on Shelf\. 6 left/ });
});
test('erasing in one window while another saves never leaves a record without a cover', async () => {
  // Either before the other window creates anything, or just before it commits.
  for (const setUpAgain of [false, true]) for (const moment of [e => e === 'POST ', isCommit]) {
    const s = fakeShelf(), a = await open(s), b = await open(s);
    await a.put('old', 1);
    barge(s, moment, async () => { await a.erase(); if (setUpAgain) await a.connect('passphrase'); });
    await assert.rejects(b.put('k', 1), e => ['conflict', 'missing'].includes(e.code) && /Nothing was saved/.test(e.message));
    assert.equal(records(s).length, 0);
    for (const job of [() => b.get('k'), () => b.list(), () => b.put('k', 1), () => b.delete('k'), () => b.forget('0'.repeat(24)), () => b.erase()]) await assert.rejects(job(), { code: 'conflict' });
    const c = await open(s);
    await c.put('k', 2); assert.equal(await c.get('k'), 2);
  }
  // The save lands after the erase has listed the records, but before the cover goes.
  const s = fakeShelf(), a = await open(s), b = await open(s), cover = s.boxes[0].id;
  barge(s, e => e === `DELETE ${cover}`, () => b.put('k', 1));
  await a.erase();
  assert.deepEqual(s.boxes, []);
});
test('a save that sleeps for an hour gives up, and one with a slow clock is not swept away', async () => {
  const s = fakeShelf();
  let now = Date.UTC(2026, 11, 29);
  const a = await open(s, { now: () => now }), b = await open(s, { now: () => now + 5 * 3_600_000 });
  await a.put('k', 'old');
  barge(s, (e, x) => e.endsWith('/pieces') && x, () => { now += 61 * 60_000; });
  await assert.rejects(a.put('k', 'new'), /Nothing was saved.*too long/);
  assert.equal(await a.get('k'), 'old');
  barge(s, isCommit, () => b.put('other', 1));
  await a.put('k', 'new');
  assert.equal(await b.get('k'), 'new');
});
test('connection trouble is never shown as a broken record', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('k', 1);
  s.fail(null, 429, 429, 429);
  await assert.rejects(a.list(), { code: 'limit' });
  s.fail(null, 'drop', 'drop', 'drop');
  await assert.rejects(a.list(), { code: 'network' });
});
test('an old version or a cover copied by hand never hides newer data', async () => {
  const s = fakeShelf();
  let now = Date.UTC(2026, 11, 29);
  const a = await open(s, { now: () => now });
  await a.put('k', 'v1'); now += 5000; await a.put('k', 'v2');
  const old = records(s)[0];
  s.boxes = s.boxes.filter(b => b !== old);
  now += 5000; await a.put('k', 'v3');
  s.boxes.push(old);
  assert.equal(await a.get('k'), 'v3');
  s.boxes.push({ ...s.boxes.find(b => /cover/.test(b.name)), id: 'copy' });
  await assert.rejects(a.put('k', 1), { code: 'conflict' });
  assert.equal(await (await open(s, { now: () => now })).get('k'), 'v3');
  assert.equal(s.boxes.filter(b => /cover/.test(b.name)).length, 1);
});
test('a short passphrase still opens an older database, but never starts or replaces one', async () => {
  const s = fakeShelf(), salt = crypto.getRandomValues(new Uint8Array(16)), old = await openVault('abc', salt);
  const proof = (await old.tabName('\0cover')).slice(4, 12).match(/../g).map(h => parseInt(h, 16));
  s.boxes = [{ id: 'x', name: 'WWDB cover 0000000a', bytes: [...salt, ...proof] }];
  const a = make(s);
  await a.connect('abc'); await a.put('k', 1);
  assert.equal(await a.get('k'), 1);
  s.boxes[0].bytes = [1]; // nobody can open it now
  const before = JSON.stringify(s.boxes);
  await assert.rejects(make(s).startOver('abc'), { code: 'passphrase', message: /at least 8/ });
  assert.equal(JSON.stringify(s.boxes), before);
  await assert.rejects(make(fakeShelf()).connect(12345678), { code: 'passphrase' });
});
test('keys and values that would come back different are refused', async () => {
  const s = fakeShelf(), a = await open(s), calls = s.log.length, loop = {};
  loop.loop = loop;
  for (const key of [5, {}, null, 'a\ud800']) await assert.rejects(a.put(key, 1), { code: 'input' });
  for (const value of [undefined, NaN, [Infinity], () => 1, Symbol('x'), 1n, new Map(), [undefined], loop]) await assert.rejects(a.put('k', value), { code: 'input' });
  // JSON would quietly turn these into something else, often into {}.
  class Money { #cents = 5; get cents() { return this.#cents; } }
  for (const value of [Promise.resolve(1), new Date(0), /x/, new Error('x'), new Uint8Array([1, 2]), new ArrayBuffer(4), Buffer.from('hi'), new Set([1]), new WeakMap(), new Money(), Object(3), Object(1n), { toJSON: () => 1 }]) {
    for (const nested of [value, { deep: [value] }]) await assert.rejects(a.put('k', nested), { code: 'input' });
  }
  await assert.rejects(a.put('k', Promise.resolve(1)), { message: /await/ });
  await assert.rejects(a.get('a\ud800'), { code: 'input' });
  assert.equal(s.log.length, calls);
  await a.put('k', { bare: Object.assign(Object.create(null), { x: 1 }), list: [true, null] });
  assert.deepEqual(await a.get('k'), { bare: { x: 1 }, list: [true, null] });
  await a.put('k', ['half \ud800', null, 1.5]);
  assert.deepEqual(await a.get('k'), ['half \ud800', null, 1.5]);
});
test('disconnecting while busy forgets the key', async () => {
  const s = fakeShelf(), a = await open(s);
  await a.put('k', 1);
  const reading = a.list(); a.lock();
  await assert.rejects(reading, { code: 'locked' });
  const b = make(s), joining = b.connect('passphrase');
  await new Promise(r => setTimeout(r)); b.lock();
  await assert.rejects(joining, { code: 'locked' });
  await assert.rejects(b.get('k'), { code: 'locked' });
});
test('a leftover that cannot be removed does not stop a save', async () => {
  const s = fakeShelf(), now = Date.UTC(2026, 11, 29), a = await open(s, { now: () => now });
  s.boxes.push({ id: 'stuck', name: `WWDB writing 0000000b ${Math.floor(now / 1000 - 90_000).toString(36)}`, bytes: [] });
  s.fail(null, null, 403); // list, look again, then the delete
  await a.put('k', 1);
  assert.equal(await a.get('k'), 1);
  await a.put('k', 2);
  assert.ok(!s.boxes.some(b => b.id === 'stuck'));
});
test('a 429 waits and is retried, a refused or dropped write is not', async () => {
  const s = fakeShelf(), waits = [], told = [], a = await open(s, { wait: async ms => { waits.push(ms); }, onWait: ms => told.push(ms) });
  waits.length = 0;
  s.fail(null, null, 429); // the list, the cover, then the save
  await a.put('k', 1);
  assert.deepEqual([waits, told], [[60_000], [60_000]]);
  for (const trouble of ['drop', 500, 400]) {
    s.fail(null, null, null, trouble);
    const calls = s.log.filter(x => x.startsWith('POST')).length;
    await assert.rejects(a.put('k', 2), /Nothing was saved/);
    assert.equal(s.log.filter(x => x.startsWith('POST')).length, calls + 2, String(trouble));
  }
  s.fail('drop', 500);
  assert.equal(await a.get('k'), 1, 'reads are safe to repeat');
  s.fail(429, 429, 429);
  await assert.rejects(a.get('k'), { code: 'limit' });
});
test('limits hold before anything is sent, and an expired login is reported', async () => {
  const s = fakeShelf();
  let token = 'token';
  const a = await open(s, { getToken: () => token }), calls = s.log.length;
  await assert.rejects(a.put('k', 'x'.repeat(300)), { code: 'limit' });
  await assert.rejects(a.put('', 1), { code: 'input' }); await assert.rejects(a.put('k'), { code: 'input' });
  assert.equal(s.log.length, calls);
  for (let i = 0; i < 4; i++) await a.put('r' + i, 'x'.repeat(180));
  await assert.rejects(a.put('r4', 'x'.repeat(180)), { code: 'limit', message: /full/ });
  await a.put('r0', 'y'.repeat(180)); // replacing doesn't count twice
  for (token of ['old', null]) await assert.rejects(a.list(), { code: 'auth' });
});
test('a save in progress in another window is left alone, and an abandoned one is swept', async () => {
  const s = fakeShelf(), now = Date.UTC(2026, 11, 29), a = await open(s, { now: () => now });
  const stamp = ms => Math.floor((now - ms) / 1000).toString(36);
  s.boxes.push({ id: 'x1', name: `WWDB writing 0000000a ${stamp(60_000)}`, bytes: [] }, { id: 'x2', name: `WWDB writing 0000000b ${stamp(25 * 3_600_000)}`, bytes: [] }, { id: 'x3', name: 'My holiday', bytes: [] });
  await a.put('k', 1);
  assert.deepEqual(s.boxes.map(b => b.id).filter(i => i[0] === 'x'), ['x1', 'x3']);
  await a.erase();
  assert.deepEqual(s.boxes.map(b => b.name), ['My holiday']);
});
