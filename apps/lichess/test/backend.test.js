import test from 'node:test';
import assert from 'node:assert/strict';
import { LichessBackend } from '../src/lichess-backend.js';
import { LichessAuth } from '../src/lichess-auth.js';
import { parseStudy, toPgn } from '../src/study-pgn.js';
import { fakeLichess } from './fake-lichess.js';

const make = (l, more = {}) => new LichessBackend({ getToken: () => 'token', fetch: l.fetch, wait: async () => {}, ...more });
const open = async (l, more) => { const db = make(l, more); await db.connect('passphrase'); return db; };
const covers = l => new Set(l.studies.flatMap(s => s.chapters).filter(c => /cover/.test(c.name)).map(c => c.name.split(' ')[2]));
// A random game can end early, so one save sometimes needs a second game. Count saves, not games.
const saves = l => new Set(records(l).map(c => c.name.replace(/-\d+of\d+$/, ''))).size;
const records = l => l.studies.flatMap(s => s.chapters).filter(c => /of/.test(c.name) && !/cover/.test(c.name));

test('a fresh browser restores everything with the passphrase, from private studies only', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('cus_1', { name: 'Asha 😀', mrr: 49 });
  await a.put('empty', '');
  await a.put('big', 'x'.repeat(1500)); // several games
  const b = await open(l);
  assert.deepEqual(await b.get('cus_1'), { name: 'Asha 😀', mrr: 49 });
  assert.equal(await b.get('empty'), '');
  assert.equal((await b.get('big')).length, 1500);
  assert.equal(await b.get('nope'), undefined);
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['big', 'cus_1', 'empty']);
  assert.equal(l.studies.length, 1);
  assert.equal(l.studies[0].visibility, 'private');
  assert.equal(l.busiest, 1, 'one request at a time');
  assert.ok(!l.log.some(x => x.includes('/api/import')), 'never the public game import');
});
test('updates replace, deletes remove, and an emptied database can be set up again', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 1); await a.put('k', 2);
  assert.equal(await a.get('k'), 2);
  assert.equal(saves(l), 1);
  assert.equal(await a.delete('k'), true);
  assert.equal(await a.delete('k'), false);
  assert.deepEqual(await a.list(), []);
  await a.put('k', 3);
  assert.equal((await a.erase()).length, 1);
  assert.deepEqual(l.studies[0].chapters.map(c => c.name), ['Chapter 1']);
  const b = await open(l);
  assert.deepEqual(await b.list(), []);
});
test('wrong passphrase fails and changes nothing', async () => {
  const l = fakeLichess(); await open(l);
  const before = structuredClone(l.studies);
  await assert.rejects(make(l).connect('nope'), { code: 'passphrase' });
  assert.deepEqual(l.studies, before);
});
test('a changed move, swapped games, a missing game and a missing cover are all caught', async () => {
  const l = fakeLichess(), a = await open(l);
  do await a.put('a', 'one'); while (records(l).length > 1); // one game, for a simple start
  await a.put('b', 'x'.repeat(400));
  const all = records(l), one = all[0], many = all.slice(1), kept = [...one.moves];
  assert.ok(many.length > 1);
  one.moves = kept.slice(0, -1);
  await assert.rejects(a.get('a'), { code: 'damaged' });
  one.moves = [kept[0] === 'a4' ? 'a3' : 'a4'];
  await assert.rejects(a.get('a'), { code: 'damaged' });
  assert.equal((await a.list()).filter(r => r.error).length, 1);
  one.moves = kept;
  assert.equal(await a.get('a'), 'one');
  [many[0].moves, many[1].moves] = [many[1].moves, many[0].moves];
  await assert.rejects(a.get('b'), { code: 'damaged' });
  const s = l.studies[0];
  s.chapters = s.chapters.filter(c => c !== many[1]);
  await assert.rejects(a.get('b'), { code: 'unfinished' });
  assert.equal(await a.forget((await a.list()).find(r => r.error).title), true);
  assert.equal(await a.get('b'), undefined);
  s.chapters = s.chapters.filter(c => !/cover/.test(c.name));
  await assert.rejects(make(l).connect('passphrase'), { code: 'damaged' });
});
test('renaming one record as another is caught', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('a', 'one'); await a.put('b', 'two');
  const [x, y] = records(l);
  [x.moves, y.moves] = [y.moves, x.moves];
  await assert.rejects(a.get('a'), { code: 'damaged' });
});
test('an interrupted save is reported, never read as the old value, and can be undone', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 'old');
  // The save lands on Lichess, but the reply is lost and one game never made it.
  l.onImport = (s, done) => { s.chapters = s.chapters.filter(c => c !== done.at(-1)); };
  l.fail(null, null, null, 'drop after'); // list, read, privacy check, then the import
  await assert.rejects(a.put('k', 'y'.repeat(400)), { code: 'network' });
  await assert.rejects(a.get('k'), { code: 'unfinished' });
  const [row] = await a.list();
  assert.equal(row.code, 'unfinished');
  assert.equal(await a.discard(row.title), true);
  assert.equal(await a.get('k'), 'old');
  assert.equal(await a.discard(row.title), false);
});
test('a save that landed without a reply is readable', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 'old');
  l.fail(null, null, null, 'drop after');
  await assert.rejects(a.put('k', 'new'), { code: 'network' });
  assert.equal(await a.get('k'), 'new');
  await a.put('k', 'newer');
  assert.equal(saves(l), 1);
});
test('if Lichess takes only some games, the save is undone and the old value stays', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 'old');
  l.importLimit = 1;
  await assert.rejects(a.put('k', 'y'.repeat(400)), { code: 'lichess' });
  assert.equal(await a.get('k'), 'old');
  assert.equal(saves(l), 1);
});
test('if Lichess returns different moves, the save is undone and the old value stays', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 'old');
  l.onImport = (s, done) => { done[0].moves = done[0].moves.slice(0, 5); };
  await assert.rejects(a.put('k', 'new'), { code: 'lichess' });
  assert.equal(await a.get('k'), 'old');
});
test('a failed clean-up still counts as saved, with a warning, and heals on the next save', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 1);
  l.fail(null, null, null, null, null, null, 'drop'); // list, read, privacy check, import, list, read, then the delete
  assert.match((await a.put('k', 2)).warning, /old games/);
  assert.equal(await a.get('k'), 2);
  await a.put('k', 3);
  assert.equal(saves(l), 1);
});
test('two windows saving at once: the slower one is told and the record stays readable', async () => {
  const l = fakeLichess(), a = await open(l), b = await open(l);
  await a.put('k', 'old');
  let barge = () => a.put('k', 'from a');
  const slow = make(l, { fetch: async (u, o) => {
    if (barge && String(u).endsWith('/import-pgn')) { const go = barge; barge = null; await go(); }
    return l.fetch(u, o);
  } });
  await slow.connect('passphrase');
  await assert.rejects(slow.put('k', 'from b'), { code: 'conflict' });
  assert.equal(await b.get('k'), 'from a');
});
test('two windows setting up at once end with one cover', async () => {
  const l = fakeLichess();
  let barge = () => open(l);
  const slow = make(l, { fetch: async (u, o) => {
    if (barge && String(u).endsWith('/import-pgn')) { const go = barge; barge = null; await go(); }
    return l.fetch(u, o);
  } });
  await slow.connect('passphrase');
  await slow.put('k', 1);
  assert.equal(covers(l).size, 1);
  assert.equal(await (await open(l)).get('k'), 1);
});
test('two windows that set up at the same moment never leave two covers, and nobody loses a record', async () => {
  const l = fakeLichess();
  let arrived = 0, go;
  const both = new Promise(r => { go = r; });
  // Each window announces itself, then waits until the other has too, so both see each other.
  const make2 = () => { let first = true; return make(l, { wait: () => new Promise(r => setTimeout(r, 60)), fetch: async (u, o) => {
    const r = await l.fetch(u, o);
    if (first && String(u).endsWith('/import-pgn')) { first = false; if (++arrived === 2) go(); await both; }
    return r;
  } }); };
  const a = make2(), b = make2();
  const done = await Promise.allSettled([a.connect('passphrase'), b.connect('passphrase')]);
  assert.ok(done.every(d => d.status === 'fulfilled' || d.reason.code === 'conflict'));
  assert.ok(covers(l).size <= 1);
  for (const [i, db] of [a, b].entries()) if (done[i].status === 'fulfilled') await db.put('k' + i, i);
  const c = await open(l);
  assert.equal(covers(l).size, 1);
  for (const i of [0, 1]) if (done[i].status === 'fulfilled') assert.equal(await c.get('k' + i), i);
});
test('a 429 waits at least a minute and then retries; other failed writes are not retried', async () => {
  const l = fakeLichess(), waits = [], a = await open(l, { wait: async ms => { waits.push(ms); } });
  waits.length = 0;
  l.fail(429);
  await a.put('k', 1);
  assert.deepEqual(waits, [60_000]);
  l.fail(429, 429, 429);
  await assert.rejects(a.get('k'), { code: 'limit' });
  for (const f of ['drop', 500]) {
    const calls = l.log.length;
    l.fail(null, null, null, f);
    await assert.rejects(a.put('k', 2));
    assert.equal(l.log.length, calls + 4);
  }
  assert.equal(await a.get('k'), 1);
});
test('size and daily limits hold, and the daily one resets', async () => {
  const l = fakeLichess();
  let now = Date.UTC(2026, 11, 29, 12), saved = null;
  const a = await open(l, { now: () => now, usage: { get: () => saved, set: v => { saved = v; } } });
  await assert.rejects(a.put('k', 'x'.repeat(5000)), { code: 'limit' });
  await a.put('k', 'x'.repeat(4000));
  const calls = l.log.length;
  await assert.rejects(a.put('j', 'x'.repeat(200)), { code: 'limit' });
  assert.equal(l.log.length, calls, 'nothing is sent once the cap is reached');
  now += 86_400_000;
  await a.put('j', 'x'.repeat(200));
});
test('a full study rolls over to a new private one', async () => {
  const l = fakeLichess(), a = await open(l);
  while (l.studies[0].chapters.length < 63) l.studies[0].chapters.push({ id: 'filler' + l.studies[0].chapters.length, name: 'mine', moves: [] });
  await a.put('k', 'x'.repeat(400));
  assert.deepEqual(l.studies.map(s => [s.name, s.visibility]), [['WWDB 1', 'private'], ['WWDB 2', 'private']]);
  assert.equal((await (await open(l)).get('k')).length, 400);
});
test('nothing is written if the study turns out not to be private', async () => {
  const l = fakeLichess(); l.forcePublic = true;
  await assert.rejects(make(l).connect('passphrase'), { code: 'lichess' });
  assert.ok(!l.log.some(x => x.endsWith('/import-pgn')));
});
test('nothing is written while the privacy check gives no clear answer, or once a study is made public', async () => {
  const l = fakeLichess(), a = await open(l), imports = () => l.log.filter(x => x.endsWith('/import-pgn')).length;
  const before = imports();
  for (const f of [['drop'], [429, 429, 429], [500]]) {
    l.fail(null, null, ...f);
    await assert.rejects(a.put('k', 1), { code: 'lichess', message: /could not confirm/ });
  }
  l.studies[0].visibility = 'public';
  await assert.rejects(a.put('k', 1), { code: 'lichess', message: /isn't private/ });
  assert.equal(imports(), before);
});
test('a slow-down during the privacy check is waited out', async () => {
  const l = fakeLichess(), a = await open(l);
  l.fail(null, null, 429);
  await a.put('k', 1);
  assert.equal(await a.get('k'), 1);
});
test('starting again helps only when the database cannot be opened', async () => {
  const l = fakeLichess(), a = await open(l);
  await a.put('k', 1);
  await assert.rejects(make(l).startOver('passphrase'), { code: 'conflict' });
  const s = l.studies[0], recovers = async () => {
    const b = make(l);
    await assert.rejects(b.connect('passphrase'), e => e.startOver === true);
    await b.startOver('new pass');
    assert.deepEqual(await b.list(), []);
    await b.put('k', 2);
    assert.equal(covers(l).size, 1);
    assert.ok(!s.chapters.some(c => /setup/.test(c.name)));
  };
  s.chapters = s.chapters.filter(c => !/cover/.test(c.name)); await recovers();
  const cover = s.chapters.find(c => /cover/.test(c.name));
  cover.moves = []; await recovers();
  s.chapters = [{ id: 'aaaaaaaa', name: `WWDB setup 0000000a ${Math.floor(Date.now() / 1000).toString(36)}`, moves: ['e4'] }]; await recovers();
});
test('a marker left by an old set-up is cleaned up by a later save', async () => {
  const l = fakeLichess(), a = await open(l), mark = age => ({ id: 'm' + String(age).padStart(7, '0'), name: `WWDB setup 0000000a ${Math.floor((Date.now() - age * 3_600_000) / 1000).toString(36)}`, moves: ['e4'] });
  l.studies[0].chapters.push(mark(25), mark(1));
  await a.put('k', 1);
  assert.deepEqual(l.studies[0].chapters.filter(c => /setup/.test(c.name)).map(c => c.id), ['m0000001']);
  assert.equal(await a.get('k'), 1);
});
test('nothing readable reaches Lichess, and a revoked login is reported', async () => {
  const l = fakeLichess();
  let sent = '';
  const a = make(l, { fetch: (u, o) => { sent += u + (o.body ?? ''); return l.fetch(u, o); } });
  await a.connect('hunter2 passphrase');
  await a.put('secret-key', 'Asha Raman');
  for (const w of ['hunter2', 'secret-key', 'Asha']) assert.ok(!sent.includes(w));
  l.revoked = true;
  await assert.rejects(a.get('secret-key'), { code: 'auth' });
});
test('study exports with comments, odd spacing and checkmates are read correctly', () => {
  const pgn = '[Event "Study: x"]\n[ChapterName "x"]\n[ChapterURL "https://lichess.org/study/aaaaaaaa/bbbbbbbb"]\n\n1. e4 { [%clk 1:00] hi } e5 2. Qh5 $1 Nc6 3. Bc4 Nf6??\n4. Qxf7# { White wins. } 1-0\n\n\n'
    + '[Event "Study: empty"]\n[ChapterName "empty"]\n\n *\n\n\n' + toPgn('y', ['d4', 'd5']);
  assert.deepEqual(parseStudy(pgn), [
    { id: 'bbbbbbbb', name: 'x', moves: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'] },
    { id: null, name: 'empty', moves: [] },
    { id: null, name: 'y', moves: ['d4', 'd5'] },
  ]);
});
test('login uses PKCE, checks the state, stores no token and revokes on sign-out', async () => {
  const kept = new Map(), calls = [];
  const storage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
  const fetch = async (u, o) => { calls.push([o.method, String(o.body ?? '')]); return o.method === 'POST' ? Response.json({ access_token: 'lio_secret', token_type: 'Bearer', expires_in: 1 }) : new Response(null, { status: 204 }); };
  const auth = new LichessAuth({ redirect: 'http://localhost:5174/', fetch, storage });
  const q = new URL(await auth.begin()).searchParams, { verifier } = JSON.parse([...kept.values()][0]);
  assert.equal(q.get('code_challenge'), Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(verifier))).toString('base64url'));
  assert.equal(q.get('scope'), 'study:read study:write');
  assert.ok(!q.toString().includes(verifier));
  await assert.rejects(auth.finish('?code=c&state=wrong'));
  assert.equal(calls.length, 0);
  const state = new URL(await auth.begin()).searchParams.get('state');
  assert.equal(await auth.finish(`?code=c&state=${state}`), true);
  assert.equal(auth.token(), 'lio_secret');
  assert.ok(![...kept.values()].join().includes('lio_secret'));
  assert.equal(await auth.signOut(), true);
  assert.equal(auth.token(), null);
  assert.equal(calls.at(-1)[0], 'DELETE');
  assert.equal(await auth.finish(''), false);
});
