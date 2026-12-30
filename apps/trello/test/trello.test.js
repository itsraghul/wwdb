// Runs against a simulator written from Trello's documentation, never the real Trello.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TrelloBackend, BOARD, LIMITS } from '../src/trello-backend.js';
import { TrelloAuth } from '../src/trello-auth.js';
import { trelloSim } from '../../../sim/trello.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';
import { inMemory } from '../../../src/usage.js';

const API = 'https://api.trello.com/1', DAY = 86_400_000, HEX = '0'.repeat(24);
const login = s => ({ key: 'sim-key', token: s.token });
const make = (s, more = {}) => new TrelloBackend({ getToken: () => login(s), fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); s.clock.advance(DAY); return db; };
const empty = () => trelloSim({ clock: virtualClock() });

// What the person using Trello has or does, outside WWDB.
const person = (s, method, path, params = {}) => s.fetch(`${API}${path}?${new URLSearchParams({ ...login(s), ...params })}`, { method }).then(async r => { assert.ok(r.ok, `${path}: ${r.status}`); return r.json(); });
const addBoard = async (s, name, lists = {}, more = {}) => {
  const board = await person(s, 'POST', '/boards/', { name, defaultLists: false, ...more });
  for (const [list, cards] of Object.entries(lists)) {
    const { id } = await person(s, 'POST', '/lists', { name: list, idBoard: board.id });
    for (const card of cards) await person(s, 'POST', '/cards', { idList: id, name: card });
  }
  return board.id;
};
// The user's own board, written straight into the state because contract() can't wait for requests.
const withHoliday = s => {
  const id = '6'.repeat(24), idList = '7'.repeat(24), prefs = { permissionLevel: 'private' };
  s.state.boards.push({ id, name: 'Holiday', desc: 'Goa', closed: false, idOrganization: null, prefs });
  s.state.lists.push({ id: idList, name: 'Packing', closed: false, idBoard: id, pos: 1 });
  s.state.cards.push({ id: '8'.repeat(24), name: 'Sunscreen', desc: '', closed: false, idBoard: id, idList, idShort: 1, pos: 1 });
  return s;
};
const newSim = () => withHoliday(empty());
const on = (s, id) => structuredClone({ board: s.state.boards.find(b => b.id === id), lists: s.state.lists.filter(l => l.idBoard === id), cards: s.state.cards.filter(c => c.idBoard === id) });
const ours = s => s.state.boards.filter(b => b.name === BOARD);
const record = s => s.state.lists.find(l => /^WWDB [0-9a-f]{24}-/.test(l.name) && !l.closed);
const cardsOf = (s, list) => s.state.cards.filter(c => c.idList === list.id).sort((a, b) => a.pos - b.pos);
const writes = s => s.log.filter(r => r.method !== 'GET').length;

contract('Trello', { sim: newSim, make, big: 60, ownStuff: s => on(s, '6'.repeat(24)) });

test('a save is one card per request, in order, with nothing in the descriptions', async () => {
  const s = newSim(), seen = [], db = await open(s, { onProgress: p => seen.push(p) });
  const { url, decks } = await db.put('k', 'hello');
  assert.match(url, /^https:\/\/trello\.com\/b\//);
  assert.equal(url, db.url);
  assert.ok(decks.length === 2 && decks.every(d => new Set(d).size === 52));
  assert.deepEqual(seen.at(-1), { done: 104, total: 104 });
  const cards = cardsOf(s, record(s));
  assert.equal(cards.length, 104);
  assert.ok(cards.every(c => c.desc === '' && /^(A|[2-9]|10|[JQK])[♠♥♦♣]$/.test(c.name)));
  const [board] = ours(s);
  assert.deepEqual([board.desc, board.prefs.permissionLevel], ['', 'private']);
  assert.ok(s.state.lists.filter(l => l.idBoard === board.id).every(l => l.name.startsWith('WWDB ')));
});

test('saves stay under the rate limit, and the largest record fits', async () => {
  const s = newSim(), told = [], value = 'x'.repeat(LIMITS.recordBytes - 16);
  // A connection far quicker than the simulator's usual 120 ms.
  const db = await open(s, { onWait: ms => told.push(ms), fetch: (u, o) => { s.clock.advance(-115); return s.fetch(u, o); } });
  await db.put('k', value);
  assert.equal(await db.get('k'), value);
  assert.deepEqual(told, []);
  assert.ok(s.log.every(r => r.status === 200));
  await assert.rejects(db.put('k', value + 'x'), { code: 'limit' });
});

test('boards that only share the name are never changed', async () => {
  const s = empty();
  const mine = [
    await addBoard(s, BOARD, { 'To do': ['Buy milk'] }),
    await addBoard(s, BOARD, { 'WWDB notes': [] }),
    await addBoard(s, BOARD, {}, { desc: 'Ideas for the joke' }),
  ];
  const before = mine.map(id => on(s, id));
  const db = await open(s);
  await db.put('k', 1);
  assert.equal(ours(s).length, 4);
  assert.equal(await (await open(s)).get('k'), 1);
  await db.erase();
  assert.deepEqual(mine.map(id => on(s, id)), before);
  assert.equal(s.state.boards.length, 3);
});

test('a list the user added to the WWDB board stops everything instead of hiding or deleting anything', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const { id } = await person(s, 'POST', '/lists', { name: 'Shopping', idBoard: ours(s)[0].id });
  const check = async () => {
    const before = JSON.stringify(s.state);
    await assert.rejects(make(s).connect('passphrase'), { code: 'conflict' });
    await assert.rejects(db.erase(), { code: 'conflict', message: /Shopping/ });
    assert.equal(JSON.stringify(s.state), before);
  };
  await check();
  await person(s, 'PUT', `/lists/${id}`, { closed: true }); // archived lists would be deleted too
  await check();
  await person(s, 'PUT', `/lists/${id}/idBoard`, { value: '6'.repeat(24) });
  await person(s, 'POST', '/cards', { idList: record(s).id, name: 'Buy milk' });
  await assert.rejects(db.erase(), { code: 'conflict', message: /Buy milk/ });
  assert.equal(ours(s).length, 1);
});

test('a closed board and a half-finished erase are reported, never replaced by an empty database', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const [{ id }] = ours(s);
  await person(s, 'PUT', `/boards/${id}`, { closed: true });
  await assert.rejects(make(s).connect('passphrase'), { code: 'conflict', message: /closed/ });
  await assert.rejects(db.put('k', 2), { code: 'conflict' });
  await person(s, 'PUT', `/boards/${id}`, { closed: false });
  assert.equal(await (await open(s)).get('k'), 1);

  const calls = s.log.length;
  const cut = make(s, { fetch: (u, o) => (o.method === 'DELETE' ? Promise.reject(new TypeError('gone')) : s.fetch(u, o)) });
  await cut.connect('passphrase');
  await assert.rejects(cut.erase(), { code: 'network' });
  assert.ok(s.log.length > calls && ours(s)[0].closed);
  await assert.rejects(make(s).connect('passphrase'), { code: 'conflict', message: /closed/ });
  await db.erase(); // trying again finishes it
  assert.equal(ours(s).length, 0);
  assert.deepEqual(await (await open(s)).list(), []);
});

// What "Copy board" or a careless reopening leaves behind.
const copyBoard = (s, board) => {
  const copied = id => '7' + id.slice(1), copy = { ...structuredClone(board), id: copied(board.id) };
  for (const l of s.state.lists.filter(l => l.idBoard === board.id)) s.state.lists.push({ ...l, id: copied(l.id), idBoard: copy.id });
  for (const c of s.state.cards.filter(c => c.idBoard === board.id)) s.state.cards.push({ ...c, id: copied(c.id), idBoard: copy.id, idList: copied(c.idList) });
  s.state.boards.push(copy);
  return copy;
};

test('two boards with a database in them: the user chooses, and nothing changes until then', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  // The simulator builds a board's link from the end of its id, so give the copy a link of its own.
  const [original] = ours(s), copy = copyBoard(s, original), fetch = async (u, o) => {
    const r = await s.fetch(u, o);
    if (!r.ok || !String(u).includes('/members/me/boards')) return r;
    return Response.json((await r.json()).map(b => (b.id === copy.id ? { ...b, url: 'https://trello.com/b/theCopy/x' } : b)));
  };
  original.closed = true;
  const b = await open(s, { fetch }); // a closed one is out of the way
  await b.put('k', 'new');
  original.closed = false;
  const before = writes(s), links = [db.url, b.url];
  assert.notEqual(links[0], links[1]);
  for (let i = 0; i < 2; i++) { // in whatever order Trello lists them
    await assert.rejects(make(s, { fetch }).connect('passphrase'), e => e.code === 'conflict' && links.every(l => e.message.includes(l)));
    s.state.boards.reverse();
  }
  assert.equal(writes(s), before);
  original.closed = true;
  assert.equal(await (await open(s, { fetch })).get('k'), 'new');
});

test('an empty spare board does not get in the way', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  await addBoard(s, BOARD); // left by a setup that was cut short
  for (let i = 0; i < 2; i++) { assert.equal(await (await open(s)).get('k'), 1); s.state.boards.reverse(); }
  assert.equal(ours(s).length, 2);
});

// The simulator says this user made every board, so this changes the maker on its way back.
const madeBy = (s, makers) => async (u, o) => {
  const r = await s.fetch(u, o);
  if (!r.ok || !String(u).includes('/members/me/boards')) return r;
  return Response.json((await r.json()).map(b => (b.id in makers ? { ...b, idMemberCreator: makers[b.id] } : b)));
};

test('a WWDB board that somebody else shared is never used, changed or set up on', async () => {
  for (const used of [true, false]) {
    const s = newSim();
    if (used) { const hers = make(s); await hers.connect('her passphrase'); await hers.put('k', 'hers'); } else await addBoard(s, BOARD);
    const [{ id }] = ours(s), before = on(s, id), fetch = madeBy(s, { [id]: 'f'.repeat(24) });
    s.clock.advance(DAY);
    const db = await open(s, { fetch });
    await db.put('k', 'mine');
    assert.equal(ours(s).length, 2);
    assert.equal(await (await open(s, { fetch })).get('k'), 'mine');
    await db.erase();
    assert.deepEqual(on(s, id), before);
    assert.deepEqual(ours(s).map(b => b.id), [id]);
  }
  const s = newSim();
  await open(s);
  const before = writes(s);
  await assert.rejects(make(s, { fetch: madeBy(s, { [ours(s)[0].id]: undefined }) }).connect('passphrase'), { code: 'trello', message: /who made/ });
  assert.equal(writes(s), before);
});

test('a window left open after an erase is told, whatever it does next', async () => {
  const s = newSim(), a = await open(s), stale = await open(s), clash = { code: 'conflict', message: /another window/ };
  const all = async () => {
    for (const job of [() => stale.get('k'), () => stale.list(), () => stale.put('k', 2), () => stale.delete('k'), () => stale.erase()]) await assert.rejects(job(), clash);
  };
  await a.put('k', 1);
  assert.deepEqual(await a.erase(), []);
  await all();
  await a.connect('new passphrase'); // set up again, on another board
  s.clock.advance(DAY);
  await a.put('good', 'kept');
  await all();
  assert.equal(await a.get('good'), 'kept');
});

test("an erase during another window's save is reported, at any point of the save", async () => {
  for (const at of [/fields=limits/, /\/lists\?name=/, /\/cards$/, /\/lists\/.*\/cards\?/, /name=WWDB\+[0-9a-f]{24}/]) {
    const s = newSim(), a = await open(s);
    let armed = false;
    const b = await open(s, { fetch: async (u, o) => { if (armed && at.test(u)) { armed = false; await a.erase(); } return s.fetch(u, o); } });
    armed = true;
    await assert.rejects(b.put('k', 1), { code: 'conflict', message: /another window/ }, String(at));
    assert.equal(armed, false);
    assert.equal(ours(s).length, 0);
  }
});

test('a clock set back does not hold up the next request', async () => {
  const s = newSim(), waits = [];
  let back = 0;
  const db = await open(s, { now: () => s.clock.now() - back, wait: async ms => { waits.push(ms); await s.clock.sleep(ms); } });
  waits.length = 0; back = 2 * DAY; // open() moved it one day on
  await db.get('k');
  assert.ok(waits.every(ms => ms <= 125), String(waits));
});

test('an empty board left by a cut-off setup is used, and two windows setting up at once share one', async () => {
  const s = newSim();
  await addBoard(s, BOARD);
  await open(s);
  assert.equal(ours(s).length, 1);
  const t = newSim(), a = make(t), b = make(t);
  const done = await Promise.allSettled([a.connect('passphrase'), b.connect('passphrase')]);
  assert.ok(done.every(r => r.status === 'fulfilled' || r.reason.code === 'conflict'), JSON.stringify(done.map(r => r.reason?.stack)));
  const c = await open(t);
  await c.put('k', 1);
  assert.equal(await (await open(t)).get('k'), 1);
  assert.equal(ours(t).length, 1);
});

test('card and list limits stop a save before anything is written', async () => {
  const s = newSim(), db = await open(s, { usage: inMemory() });
  await db.put('k', 'a');
  const full = { ...s.state.limits };
  const refused = async (limits, message) => {
    Object.assign(s.state.limits, full, limits);
    s.clock.advance(DAY);
    const before = writes(s);
    await assert.rejects(db.put('k', 'b'), { code: 'limit', message });
    assert.equal(writes(s), before);
  };
  // A cover and one record of two decks are 156 cards, and a save needs 104 more until the old copy goes.
  await refused({ openCardsPerBoard: 259 }, /Delete a record/);
  await refused({ totalCardsPerBoard: 259 }, /erase the database/);
  await refused({ openListsPerBoard: 2 }, /Delete a record/);
  await refused({ totalListsPerBoard: 3 }, /erase the database/);
  Object.assign(s.state.limits, full, { openCardsPerBoard: 260, totalCardsPerBoard: 260, openListsPerBoard: 3, totalListsPerBoard: 4 });
  await db.put('k', 'b');
  assert.equal(await db.get('k'), 'b');
});

test('the documented limits apply when Trello does not report any', async () => {
  const s = newSim();
  const db = await open(s, { fetch: async (u, o) => {
    const r = await s.fetch(u, o);
    return String(u).includes('fields=limits') ? Response.json({ id: HEX, closed: false }) : r;
  } });
  await db.put('k', 1);
  const list = record(s), other = { ...s.state.lists[0], id: '6'.repeat(24), name: 'Groceries' };
  s.state.lists.push(other);
  for (let i = 0; i < 4800; i++) s.state.cards.push({ id: (0x70000000 + i).toString(16) + '0'.repeat(16), name: 'A♠', desc: '', closed: false, idBoard: list.idBoard, idList: other.id, idShort: i, pos: 1e9 + i });
  const before = writes(s);
  s.clock.advance(DAY);
  await assert.rejects(db.put('k', 2), { code: 'limit' }); // counted across five pages
  assert.equal(writes(s), before);
});

test('cards of deleted records stop counting, even if archiving them was cut off', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  await db.put('k', 1.5);
  assert.equal(s.state.cards.filter(c => !c.closed && c.name !== 'Sunscreen').length, 156);
  const cut = await open(s, { fetch: (u, o) => (/archiveAllCards/.test(u) ? Promise.reject(new TypeError('gone')) : s.fetch(u, o)) });
  await cut.put('k', 2);
  assert.equal(await cut.delete('k'), true);
  assert.equal(await db.get('k'), undefined);
  assert.equal(s.state.cards.filter(c => !c.closed).length, 1 + 52 + 208);
  s.state.limits.openCardsPerBoard = 200;
  s.clock.advance(DAY);
  await db.put('k', 3);
  assert.equal(await db.get('k'), 3);
  assert.equal(s.state.cards.filter(c => !c.closed).length, 1 + 156);
});

test('cards moved across decks, sharing a place, added or taken away are caught', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'the right value');
  const clean = JSON.stringify(s.state);
  const hurt = {
    'moved to the next deck': c => { c[3].pos = (c[70].pos + c[71].pos) / 2; },
    'swapped between decks': c => { const other = c.slice(52).find(x => x.name !== c[3].name); [c[3].pos, other.pos] = [other.pos, c[3].pos]; }, // swapping two equal cards changes nothing
    'decks swapped': c => c.forEach((x, i) => { x.pos = i < 52 ? x.pos + 1e9 : x.pos; }),
    'same place': c => { c[4].pos = c[3].pos; },
    'same place, in the right order by luck': c => { c[4].pos = c[3].pos; [c[3].name, c[4].name] = [c[4].name, c[3].name]; },
    'one archived': c => { c[9].closed = true; },
    'all archived': c => c.forEach(x => { x.closed = true; }),
    renamed: c => { c[0].name = 'Joker'; },
  };
  for (const [what, change] of Object.entries(hurt)) {
    s.state = JSON.parse(clean);
    change(cardsOf(s, record(s)));
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  s.state = JSON.parse(clean);
  await person(s, 'POST', '/cards', { idList: record(s).id, name: 'A♠' });
  await assert.rejects(db.get('k'), { code: 'damaged' });
});

test('a record replaced by another window while it is being read is read again', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'old');
  let armed = false;
  const b = await open(s, { fetch: async (u, o) => {
    if (armed && /\/lists\/.*\/cards/.test(u)) { armed = false; await a.put('k', 'new'); }
    return s.fetch(u, o);
  } });
  armed = true;
  assert.equal(await b.get('k'), 'new');
  assert.equal(armed, false);
});

test('long lists are read to the end or refused, never cut short', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  // 1,500 extra cards made 8 a second, so a page can end in the middle of a second.
  for (let i = 0; i < 1500; i++) s.state.cards.push({ ...s.state.cards.at(-1), id: (0x70000000 + Math.floor(i / 8)).toString(16) + i.toString(16).padStart(16, '0'), pos: 1e9 + i });
  s.log.length = 0;
  await assert.rejects(db.get('k'), { code: 'damaged' });
  assert.equal(s.log.filter(r => r.path.endsWith('/cards')).length, 2);
  // This one sits in the second that the first page ends in.
  const edge = s.state.cards.find(c => c.pos === 1e9 + 498);
  edge.name = 'Buy milk';
  await assert.rejects(db.erase(), { code: 'conflict', message: /Buy milk/ });
  edge.name = 'A♠';
  await db.erase(); // every card has one of our names, so nothing of the user's is lost
  assert.equal(s.state.cards.length, 1);

  const t = empty();
  for (let i = 0; i < 1000; i++) t.state.boards.push({ id: i.toString(16).padStart(24, '1'), name: 'b' + i, desc: '', closed: false, prefs: {} });
  await assert.rejects(make(t).connect('passphrase'), /may have left some boards out/);
  assert.equal(writes(t), 0);
});

test('a login that ended is not confused with something the login may not do', async () => {
  const s = newSim(), db = await open(s);
  const answer = (status, body) => async (u, o) => (o.method === 'POST' ? new Response(body, { status }) : s.fetch(u, o));
  const saving = async (status, body) => {
    let live = s.fetch;
    const d = await open(s, { fetch: (u, o) => live(u, o) });
    live = answer(status, body);
    return d.put('k', 1).then(() => null, e => e);
  };
  assert.equal((await saving(401, 'invalid token')).code, 'auth');
  const other = await saving(401, 'unauthorized permission requested');
  assert.deepEqual([other.code, /unauthorized permission/.test(other.message)], ['trello', true]);
  assert.match((await saving(403, 'Too many cards')).message, /Too many cards/);
  s.fail(429);
  const waits = [];
  assert.deepEqual(await make(s, { onWait: ms => waits.push(ms) }).connect('passphrase'), undefined);
  assert.deepEqual(waits, [60_000]);
  s.revoked = true;
  await assert.rejects(db.list(), { code: 'auth' });
});

test('the login never appears in an address or a body', async () => {
  const s = newSim(), sent = [];
  const db = await open(s, { fetch: (u, o) => { sent.push([String(u), o.body ?? '', o.headers.Authorization]); return s.fetch(u, o); } });
  await db.put('k', 1); await db.get('k'); await db.delete('k'); await db.erase();
  assert.ok(sent.length > 150);
  for (const [address, body, header] of sent) {
    assert.ok(!/sim-token|sim-key/.test(address + body), address);
    assert.equal(header, 'OAuth oauth_consumer_key="sim-key", oauth_token="sim-token"');
  }
});

// ---------- login ----------
const memory = () => { const m = new Map(); return { m, getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const REDIRECT = 'http://localhost:5175/callback.html';
const newAuth = (more = {}) => { const storage = memory(); return { storage, auth: new TrelloAuth({ key: 'sim-key', redirect: REDIRECT, storage, ...more }) }; };
const search = address => new URL(new URL(address).searchParams.get('return_url')).search;

test('login asks for one hour and only read and write, and keeps the token in memory', () => {
  let now = 1e12;
  const { auth, storage } = newAuth({ now: () => now }), address = auth.begin(), q = new URL(address).searchParams;
  assert.ok(address.startsWith('https://trello.com/1/authorize?'));
  assert.deepEqual(['key', 'scope', 'expiration', 'response_type', 'callback_method'].map(k => q.get(k)), ['sim-key', 'read,write', '1hour', 'token', 'fragment']);
  assert.ok(q.get('return_url').startsWith(REDIRECT + '?state='));
  assert.equal(auth.finish('', ''), false);
  assert.equal(auth.token(), null);
  assert.equal(auth.finish(search(address), '#token=secret-token'), true);
  assert.deepEqual(auth.token(), { key: 'sim-key', token: 'secret-token' });
  assert.equal(storage.m.size, 0);
  now += 3_600_000;
  assert.equal(auth.token(), null);
});

test('a login that started elsewhere, was replayed, refused or malformed is not accepted', () => {
  const { auth } = newAuth();
  assert.throws(() => auth.finish('', '#token=theirs'), /did not start here/);
  const first = search(auth.begin());
  assert.throws(() => auth.finish('?state=guess', '#token=theirs'), /did not start here/);
  assert.throws(() => auth.finish(first, '#token=theirs'), /did not start here/); // one try only
  assert.throws(() => auth.finish(search(auth.begin()), '#token=&error=User%20denied'), /cancelled/);
  assert.throws(() => auth.finish(search(auth.begin()), '#token=a%22%0Ab'), /failed/);
  assert.equal(auth.token(), null);
  assert.throws(() => newAuth({ key: '' }).auth.begin(), /API key/);
});

test('signing out is true only when Trello confirms it', async () => {
  const s = empty(), signedIn = f => { const { auth } = newAuth({ fetch: f }); auth.finish(search(auth.begin()), '#token=sim-token'); return auth; };
  const auth = signedIn(s.fetch);
  assert.equal(await auth.signOut(), true);
  assert.ok(s.revoked);
  assert.equal(auth.token(), null);
  assert.equal(await auth.signOut(), false);
  assert.equal(await signedIn(s.fetch).signOut(), false);
  assert.equal(await signedIn(async () => { throw new TypeError('network'); }).signOut(), false);
});
