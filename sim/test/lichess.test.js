import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { lichessSim } from '../lichess.js';
import { virtualClock } from '../kit.js';
import { LichessBackend } from '../../apps/lichess/src/lichess-backend.js';

const SITE = 'https://lichess.org', DAY = 86_400_000, ME = { Authorization: 'Bearer sim-token' };
const STUDY = { name: 'WWDB 1', visibility: 'private', computer: 'nobody', explorer: 'nobody', cloneable: 'nobody', shareable: 'owner', chat: 'nobody' };
const game = (name, moves = '1. e4 e5') => `[Event "${name}"]\n[ChapterName "${name}"]\n[Result "*"]\n\n${moves} *`;

function setup(options) {
  const clock = virtualClock(), sim = lichessSim({ clock, ...options });
  const call = (method, path, body, headers = ME) => sim.fetch(SITE + path, { method, headers, body: body && new URLSearchParams(body) });
  const json = async (...request) => { const r = await call(...request); assert.equal(r.status, 200, request.slice(0, 2).join(' ')); return r.json(); };
  const status = async (expected, ...request) => assert.equal((await call(...request)).status, expected, request.slice(0, 2).join(' '));
  const create = async (more = {}) => (await json('POST', '/api/study', { ...STUDY, ...more })).id;
  const add = (id, ...games) => json('POST', `/api/study/${id}/import-pgn`, { pgn: games.join('\n\n\n') });
  const chapters = id => sim.state.studies.find(s => s.id === id).chapters;
  const backend = () => new LichessBackend({ getToken: () => sim.token, fetch: sim.fetch, wait: clock.sleep, now: clock.now });
  const open = async () => { const db = backend(); await db.connect('passphrase'); return db; };
  return { clock, sim, call, json, status, create, add, chapters, backend, open };
}

// ---------- the API ----------
test('the login is checked, and deleting the token ends it', async () => {
  const { sim, call, json, status } = setup();
  assert.equal((await json('GET', '/api/account')).id, 'practice');
  await status(401, 'GET', '/api/account', null, {});
  const wrong = await call('GET', '/api/account', null, { Authorization: 'Bearer no' });
  assert.deepEqual([wrong.status, await wrong.json()], [401, { error: 'No such token' }]);
  await status(204, 'DELETE', '/api/token');
  assert.equal(sim.revoked, true);
  await status(401, 'GET', '/api/study/by/practice');
});

test('a study needs every setting, starts with one empty chapter, and is listed newest first', async () => {
  const { call, create, chapters, clock } = setup();
  const { chat, ...missing } = STUDY;
  assert.deepEqual(await (await call('POST', '/api/study', missing)).json(), { error: { chat: ['This field is required'] } });
  assert.equal((await call('POST', '/api/study', { ...STUDY, visibility: 'secret' })).status, 400);
  const id = await create();
  assert.match(id, /^\w{8}$/);
  assert.deepEqual(chapters(id).map(c => [c.name, c.moves]), [['Chapter 1', []]]);
  clock.advance(1000);
  await create({ name: 'WWDB 2' });
  const listed = await call('GET', '/api/study/by/practice');
  assert.equal(listed.headers.get('Content-Type'), 'application/x-ndjson');
  assert.deepEqual((await listed.text()).trim().split('\n').map(l => JSON.parse(l).name), ['WWDB 2', 'WWDB 1', 'Openings to learn']);
});

test('strangers cannot read or list a private study, and "nobody" shuts out its owner too', async () => {
  const { call, status, create } = setup();
  const id = await create(), shut = await create({ shareable: 'nobody' }), open = await create({ visibility: 'public', shareable: 'everyone' });
  await status(401, 'GET', `/api/study/${id}.pgn`, null, {});
  await status(200, 'GET', `/api/study/${id}.pgn`);
  await status(403, 'GET', `/api/study/${shut}.pgn`);
  await status(200, 'GET', `/api/study/${open}.pgn`, null, {});
  await status(404, 'GET', '/api/study/aaaaaaaa.pgn');
  assert.equal((await (await call('GET', '/api/study/by/practice', null, {})).text()).trim().split('\n').length, 1);
});

test('imported games come back as Lichess writes them, and stop at an illegal move', async () => {
  const { call, create, add } = setup();
  const id = await create();
  const { chapters, error } = await add(id, game('a', '1. e4 {hi} e5 2. Ke3 Nc6'), game('b', '1. f3 e5 2. g4 Qh4'));
  assert.equal(error, null);
  const text = await (await call('GET', `/api/study/${id}/${chapters[0].id}.pgn`)).text();
  assert.match(text, /\[ChapterName "a"\]\n\[ChapterURL "https:\/\/lichess.org\/study\/\w{8}\/\w{8}"\]/);
  assert.match(text, /\n\n1\. e4 e5 \*\n\n\n$/);
  const whole = query => call('GET', `/api/study/${id}.pgn${query}`).then(r => r.text());
  assert.match(await whole(''), /2\. g4 Qh4# \{ 0-1 Black wins by checkmate\. \} \*/);
  assert.match(await whole('?comments=false'), /2\. g4 Qh4# \*/);
  assert.match(await whole(''), /\[ChapterName "Chapter 1"\][^*]*\[Orientation "white"\]\n\n \*\n\n\n/);
});

test('chapter names are cleaned and cut to 80 characters', async () => {
  const { create, add } = setup();
  const id = await create();
  const { chapters } = await add(id, game(`  ﬁve\u00ad\u2028  ${'x'.repeat(100)}  `), game('½ \u202eok'), '[White "A"]\n[Black "B"]\n\n1. e4 *', '[Result "*"]\n\n1. e4 *');
  assert.deepEqual(chapters.map(c => c.name), [`five  ${'x'.repeat(74)}`, '½ ok', 'A - B', 'Chapter 5']);
});

test('a 65th chapter is refused but earlier ones stay, and one chapter always remains', async () => {
  const { json, status, create, add, chapters } = setup();
  const id = await create();
  assert.equal((await add(id, ...Array.from({ length: 60 }, (_, i) => game(`g${i}`)))).chapters.length, 60);
  const over = await add(id, ...Array.from({ length: 5 }, (_, i) => game(`h${i}`)));
  assert.deepEqual([over.chapters.length, over.error], [3, 'Too many chapters']);
  for (const c of [...chapters(id)]) await status(204, 'DELETE', `/api/study/${id}/${c.id}`);
  assert.deepEqual(chapters(id).map(c => c.name), ['Chapter 1']);
  await status(204, 'DELETE', `/api/study/${id}/gone0000`);
  await status(404, 'DELETE', '/api/study/gone0000/gone0000');
  assert.deepEqual(await json('POST', '/api/study/gone0000/import-pgn', { pgn: game('x') }), { chapters: [], error: null });
  assert.match((await add(id, game('big', 'e4 '.repeat(40_000)))).error, /too large/);
});

test('30 new studies and 1,000 imported chapters a day, also after a reload', async () => {
  const { clock, sim, status, create, add } = setup();
  const ids = [];
  for (let i = 0; i < 30; i++) ids.push(await create({ name: `WWDB ${i + 1}` }));
  await status(429, 'POST', '/api/study', STUDY);
  const batch = Array.from({ length: 50 }, (_, i) => game(`g${i}`, '1. e4'));
  for (let i = 0; i < 20; i++) await add(ids[i], ...batch);
  await status(429, 'POST', `/api/study/${ids[20]}/import-pgn`, { pgn: game('x') });
  const again = lichessSim({ clock, state: JSON.parse(JSON.stringify(sim.state)) });
  const send = () => again.fetch(`${SITE}/api/study`, { method: 'POST', headers: ME, body: new URLSearchParams(STUDY) });
  assert.equal((await send()).status, 429);
  clock.advance(DAY);
  assert.equal((await send()).status, 200);
});

test('a request that starts during another is refused', async () => {
  const { call } = setup();
  const both = await Promise.all([call('GET', '/api/account'), call('GET', '/api/account')]);
  assert.deepEqual(both.map(r => r.status), [200, 429]);
  assert.equal((await call('GET', '/api/account')).status, 200);
});

// ---------- the existing connector ----------
test('the connector saves, restores in a second instance, lists and deletes, and leaves the user\'s study alone', async () => {
  const { clock, sim, open } = setup(), own = structuredClone(sim.state.studies[0]);
  const a = await open();
  await a.put('cus_1', { name: 'Asha 😀', mrr: 49 });
  await a.put('big', 'x'.repeat(1500));
  await a.put('cus_1', { name: 'Asha', mrr: 50 });
  const b = await open();
  assert.deepEqual(await b.get('cus_1'), { name: 'Asha', mrr: 50 });
  assert.equal((await b.get('big')).length, 1500);
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['big', 'cus_1']);
  assert.ok(sim.view().every(c => c.kind === 'chapter' && c.items.length));
  assert.equal(await b.delete('cus_1'), true);
  assert.equal(await a.get('cus_1'), undefined);
  assert.equal(sim.busiest, 1);
  clock.advance(DAY);
  await b.erase();
  assert.deepEqual(sim.view(), []);
  assert.deepEqual(sim.state.studies[0], own);
  assert.deepEqual(sim.state.studies.slice(1).map(s => [s.visibility, s.chapters.map(c => c.name)]), [['private', ['Chapter 1']]]);
});

test('every kind of tampering keeps the game legal and is caught by the connector', async () => {
  const { sim, open, backend } = setup(), db = await open();
  await db.put('k', { name: 'Asha', plan: 'pro' });
  const clean = JSON.stringify(sim.state), record = sim.view().find(c => !c.name.startsWith('WWDB cover'));
  const restore = () => Object.assign(sim.state, JSON.parse(clean));
  for (const kind of ['move', 'remove', 'edit']) {
    assert.equal(sim.tamper(kind, record.id), true);
    const { items } = sim.view().find(c => c.id === record.id), g = new Chess();
    assert.notDeepEqual(items, record.items);
    items.forEach(m => g.move(m));
    assert.deepEqual(g.history(), items);
    await assert.rejects(db.get('k'), { code: 'damaged' }, kind);
    assert.equal((await db.list())[0].code, 'damaged');
    restore();
  }
  assert.deepEqual(await db.get('k'), { name: 'Asha', plan: 'pro' });
  sim.tamper('edit', sim.view().find(c => c.name.startsWith('WWDB cover')).id);
  await assert.rejects(backend().connect('passphrase'), e => ['damaged', 'passphrase'].includes(e.code));
  assert.equal(sim.tamper('edit', 'myChapt1'), false, 'the user\'s own chapters are not containers');
  assert.equal(sim.tamper('move', 'nothing'), false);
});

test('a lost reply and a rate limit are survived', async () => {
  const { sim, open } = setup(), db = await open();
  await db.put('k', 'old');
  sim.fail(null, null, null, 'drop after'); // list, read, privacy check, then the import
  await assert.rejects(db.put('k', 'new'), { code: 'network' });
  assert.equal(await db.get('k'), 'new');
  sim.fail(429);
  assert.equal(await db.get('k'), 'new');
});
