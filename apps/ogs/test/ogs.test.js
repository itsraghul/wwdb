// Runs against a simulator written from OGS's documentation and public client code, never the real OGS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OgsBackend, LIMITS } from '../src/ogs-backend.js';
import { OgsAuth } from '../src/ogs-auth.js';
import { decode } from '../../../src/codecs/go.js';
import { ogsSim } from '../../../sim/ogs.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';
import { inMemory } from '../../../src/usage.js';

const DAY = 86_400_000;
const newSim = options => ogsSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new OgsBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const LABEL = /^WWDB [0-9a-f]{24}-/;
// Everything outside WWDB's own collections.
const ownStuff = s => {
  const { collections, games } = s.state, ours = new Set(collections.filter(c => /^WWDB /.test(c.name)).map(c => c.id));
  return structuredClone({ collections: collections.filter(c => !ours.has(c.id)), games: games.filter(g => !ours.has(g.collection)) });
};
const label = s => s.state.collections.find(c => LABEL.test(c.name));
const box = s => s.state.collections.find(c => c.id === label(s)?.parent);
const game = s => s.state.games.find(g => g.collection === box(s)?.id);
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const ours = s => s.state.collections.filter(c => /^WWDB /.test(c.name)).length;

contract('Online-Go', { sim: newSim, make, big: 130, ownStuff });

// Calls `then` just before the first request that matches, once.
const before = (s, method, pattern, then) => {
  let waiting = true;
  return async (url, options = {}) => {
    if (waiting && (options.method ?? 'GET') === method && pattern.test(url)) { waiting = false; await then(); }
    return s.fetch(url, options);
  };
};

test('a save is one private game that says nothing about the data', async () => {
  const s = newSim(), db = await open(s), progress = [];
  const watched = await open(s, { onProgress: p => progress.push(p) });
  const { url, moves } = await watched.put('k', 'hello');
  assert.equal(url, `https://online-go.com/game/${game(s).id}`);
  assert.match(moves[0], /^B[a-s]{2}$/);
  assert.deepEqual(progress, [{ done: moves.length, total: moves.length }]);
  assert.ok(s.state.collections.filter(c => /^WWDB /.test(c.name)).every(c => c.private));
  const words = () => game(s).sgf.replace(/;[BW]\[\w\w\]/g, ''), first = words();
  await db.put('k', 'jello');
  assert.equal(words(), first, 'only the stones differ');
  // Even the moves of a full record stay within an ordinary game.
  const room = LIMITS.recordBytes - JSON.stringify({ k: 'k', v: '' }).length;
  assert.equal((await db.put('k', 'x'.repeat(room))).moves.length, 189);
  assert.equal(await db.get('k'), 'x'.repeat(room));
  await assert.rejects(db.put('k', 'x'.repeat(room + 1)), { code: 'limit' });
});

test('requests keep to one a second, so OGS never has to refuse one', async () => {
  const s = newSim(), waits = [], db = await open(s, { onWait: ms => waits.push(ms) });
  for (const k of ['a', 'b', 'c']) await db.put(k, 1);
  await db.list(); await db.delete('a'); await db.erase();
  assert.deepEqual(waits, []);
  assert.ok(s.log.every(r => r.status === 200), 'nothing was refused');
});

test('a throttled request waits a minute and goes on, then gives up', async () => {
  const s = newSim(), waits = [], db = await open(s, { onWait: ms => waits.push(ms) });
  s.fail(null, null, 429); // the upload's collection was refused, so nothing was made
  await db.put('k', 1);
  assert.deepEqual(waits, [60_000]);
  s.fail(null, 429, 429, 429);
  await assert.rejects(db.put('k', 2), { code: 'limit' });
  assert.equal(await db.get('k'), 1);
});

test('a login that ends during a save changes nothing, and the leftovers go a day later', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  let token = s.token;
  const dying = make(s, { getToken: () => token, fetch: before(s, 'POST', /games\/sgf/, () => { token = null; }) });
  await dying.connect('passphrase');
  // The token is only asked for before the next request, so the upload still arrives and the check after it fails.
  await assert.rejects(dying.put('k', 'new'), { code: 'auth', message: /Nothing was saved/ });
  assert.equal(await db.get('k'), 'old');
  assert.equal(ours(s), 5, 'the cover, the record and one leftover');
  s.clock.advance(2 * DAY);
  await db.put('other', 1);
  assert.equal(ours(s), 6);
});

test('a connection that drops at any step of a save leaves the old or the new value', async () => {
  for (const kind of ['drop', 'drop after', 500]) for (let step = 0; step < 16; step++) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    const own = JSON.stringify(ownStuff(s)), before = s.log.length;
    s.fail(...Array(step).fill(null), kind);
    const result = await db.put('k', 'new').then(() => 'saved', e => e), what = `${kind} at step ${step}`;
    s.fail();
    const got = await (await open(s)).get('k');
    if (result === 'saved') assert.equal(got, 'new', what);
    else {
      assert.ok(result.code, `${what}: ${result.stack}`);
      if (/^Nothing was saved/.test(result.message)) assert.equal(got, 'old', what);
      else assert.ok(['old', 'new'].includes(got), what);
    }
    assert.ok(s.log.length > before + step, `${what} was reached`);
    assert.equal(JSON.stringify(ownStuff(s)), own, what);
    s.clock.advance(2 * DAY);
    await db.put('k', 'after');
    assert.equal(await db.get('k'), 'after', what);
    assert.equal(ours(s), 4, `${what}: leftovers were swept up`);
  }
});

test('a delete that stops halfway never brings a value back', async () => {
  for (const kind of ['drop', 'drop after', 500]) for (let step = 0; step < 6; step++) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'v');
    const own = JSON.stringify(ownStuff(s));
    s.fail(...Array(step).fill(null), kind);
    const result = await db.delete('k').then(() => 'deleted', e => e.code);
    s.fail();
    const got = await db.get('k');
    // Until the name is gone the record is whole. After that it doesn't exist, whatever else is left.
    assert.ok(got === undefined || (got === 'v' && result !== 'deleted'), `${kind} at step ${step}: ${got}`);
    await db.delete('k');
    assert.equal(await db.get('k'), undefined);
    assert.equal(JSON.stringify(ownStuff(s)), own);
  }
});

test('two windows saving the same record never lose track of it', async () => {
  for (const [method, pattern] of [['POST', /games\/sgf/], ['GET', /\/sgf\?/], ['POST', /collections$/]]) {
    const s = newSim(), b = await open(s);
    await b.put('k', 'old');
    let on = false;
    const hooked = before(s, method, pattern, () => b.put('k', 'theirs'));
    const a = await open(s, { fetch: (...args) => (on ? hooked : s.fetch)(...args) });
    on = true;
    await assert.rejects(a.put('k', 'mine'), { code: 'conflict', message: /another window/ });
    assert.equal(await a.get('k'), 'theirs');
    assert.equal(ours(s), 4);
  }
  // The other save lands between the last look and the commit.
  const s = newSim(), b = await open(s);
  let commits = 0;
  const a = await open(s, { fetch: async (url, options = {}) => {
    if (/collections$/.test(url) && LABEL.test(JSON.parse(options.body).name) && !commits++) await b.put('k', 'theirs');
    return s.fetch(url, options);
  } });
  await assert.rejects(a.put('k', 'mine'), { code: 'conflict' });
  assert.equal(await b.get('k'), 'theirs');
});

test('two windows setting up at once end with one database', async () => {
  const s = newSim(), a = make(s), b = make(s);
  const results = await Promise.allSettled([a.connect('passphrase'), b.connect('passphrase')]);
  for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'conflict');
  s.clock.advance(DAY);
  const c = await open(s);
  await c.put('k', 1);
  assert.equal(s.state.collections.filter(x => /^WWDB cover/.test(x.name)).length, 1);
  assert.equal(await (await open(s)).get('k'), 1);
});

test('stones moved, added or swapped for other marks count as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const g = game(s), clean = g.sgf, points = [...clean.matchAll(/\[(\w\w)\](?=;|\))/g)].map(m => m[1]);
  const free = ['aa', 'as', 'sa', 'ss', 'jj', 'ka', 'ak'].find(p => !points.includes(p)), next = points.length % 2 ? 'W' : 'B';
  const last = clean.lastIndexOf(';');
  const hurts = {
    'one more stone': clean.replace(/\)$/, `;${next}[${free}])`), 'a pass': clean.replace(/\)$/, `;${next}[])`),
    'the last stone gone': clean.slice(0, last) + ')', 'every stone gone': clean.slice(0, clean.indexOf(';B[')) + ')',
    'the last stone moved': clean.slice(0, last) + `;${clean[last + 1]}[${free}])`,
    'a stone set up first': clean.replace('SZ[19]', `SZ[19]AB[${free}]`), 'a variation': clean.slice(0, last) + `(${clean.slice(last, -1)})(;B[${free}]))`,
    'colours swapped': clean.replace(/;([BW])\[/g, (_, c) => `;${c === 'B' ? 'W' : 'B'}[`), 'not a game': 'aaa\n', 'nothing': '',
  };
  for (const [what, sgf] of Object.entries(hurts)) {
    assert.notEqual(sgf, clean, what);
    g.sgf = sgf;
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
    const [row] = await db.list();
    assert.equal(row.code, 'damaged'); assert.ok(!('value' in row), what);
  }
  // A chat or a clock next to the stones changes nothing.
  g.sgf = clean.replace(/;W\[\w\w\]/, m => `${m}C[Nice move]WL[30]`).replaceAll(';', '\n;');
  assert.equal(await db.get('k'), 'v');
  s.state.games = s.state.games.filter(x => x !== g);
  await assert.rejects(db.get('k'), { code: 'damaged' }, 'the game was deleted');
  assert.equal(await db.delete('k'), true);
  assert.equal(ours(s), 2);
});

test('a game swapped between two records opens neither', async () => {
  const s = newSim(), db = await open(s);
  await db.put('a', 1); await db.put('b', 2);
  const records = s.state.collections.filter(c => LABEL.test(c.name)).map(c => s.state.games.find(g => g.collection === c.parent));
  [records[0].sgf, records[1].sgf] = [records[1].sgf, records[0].sgf];
  for (const k of ['a', 'b']) await assert.rejects(db.get(k), { code: 'damaged' });
});

test("a collection holding something of the user's is never deleted", async () => {
  const own = {
    'their game beside ours': s => s.state.games.push({ entry: 1, id: 2, collection: box(s).id, created: 0, sgf: '(;SZ[19];B[aa])' }),
    'their game under the name': s => s.state.games.push({ entry: 1, id: 2, collection: label(s).id, created: 0, sgf: '(;SZ[19];B[aa])' }),
    'their collection beside ours': s => s.state.collections.push({ id: 3, name: 'Mine', private: true, parent: box(s).id }),
    'their collection under the name': s => s.state.collections.push({ id: 3, name: 'Mine', private: true, parent: label(s).id }),
  };
  for (const [what, add] of Object.entries(own)) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    const title = (await db.list())[0].title, clean = structuredClone(s.state);
    add(s);
    const before = writes(s), refused = { code: 'ogs', message: /something WWDB did not put there/ };
    await assert.rejects(db.delete('k'), refused, what);
    await assert.rejects(db.forget(title), refused, what);
    await assert.rejects(db.erase(), refused, what);
    assert.equal(writes(s), before, `${what}: nothing was deleted at all`);
    assert.match((await db.put('k', 'new')).warning, refused.message);
    assert.equal(await db.get('k'), 'new');
    assert.ok(s.state.games.some(g => g.id === 2) || s.state.collections.some(c => c.id === 3), what);
    s.state = clean; // the user took it out again
    await db.erase();
    assert.equal(ours(s), 0);
  }
});

test('lookalike collections that WWDB did not make are left alone', async () => {
  const s = newSim(), time = Math.floor((s.clock.now() - 3 * DAY) / 1000).toString(36);
  s.state.collections.push(
    { id: 1, name: 'WWDB cover 00000000', private: true, parent: null }, // a name at the top is not where names go
    { id: 2, name: `my WWDB writing 00000001 ${time}`, private: true, parent: null },
    { id: 3, name: `WWDB writing 00000002 ${time}`, private: true, parent: 501 }, // inside the user's own
  );
  const mine = () => structuredClone([s.state.collections.filter(c => c.id < 1000), s.state.games.filter(g => g.entry < 1000)]), before = mine();
  const db = await open(s);
  await db.put('k', 1); await db.put('k', 2);
  assert.equal(await db.get('k'), 2);
  await db.erase();
  assert.deepEqual(mine(), before);
  assert.equal(s.state.collections.filter(c => c.id >= 1000).length, 0);
});

// Found by scripts/soak.mjs --races: the name moved to the top of the library and stayed there for good.
test('a name added to a collection just as it is deleted does not stay behind', async () => {
  const s = newSim(), time = Math.floor((s.clock.now() - 60_000) / 1000).toString(36);
  s.state.collections.push(
    { id: 1, name: 'WWDB cover 00000000', private: true, parent: null }, // there all along, so it may be the user's
    { id: 700, name: `WWDB writing 00000001 ${time}`, private: true, parent: null }, // another window's, half made
  );
  s.state.games.push({ entry: 701, id: 90701, collection: 700, created: s.clock.now(), sgf: '(;SZ[19];B[aa])' });
  const late = () => { s.state.collections.push({ id: 702, name: 'WWDB cover 1a2b3c4d', private: true, parent: 700 }); };
  const db = make(s, { fetch: before(s, 'POST', /\/library\/\d+$/, late) });
  await assert.rejects(db.connect('passphrase'), { code: 'conflict', startOver: true });
  await db.startOver('passphrase');
  assert.deepEqual(s.state.collections.filter(c => [1, 700, 702].includes(c.id)).map(c => c.id), [1]);
  await db.put('k', 'v');
  assert.equal(await (await open(s)).get('k'), 'v');
});

test('a big library is read whole, and deleting never empties a collection into the open library', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  for (let i = 0; i < 3000; i++) s.state.games.push({ entry: 200_000 + i, id: 300_000 + i, collection: i % 2 ? null : 502, created: i, sgf: '(;SZ[19];B[aa])' });
  for (let i = 0; i < 300; i++) s.state.collections.push({ id: 400_000 + i, name: `Lesson ${i}`, private: false, parent: i % 3 ? null : 503 });
  const own = ownStuff(s);
  assert.equal(await (await open(s)).get('k'), 'v');
  await db.erase();
  assert.deepEqual(ownStuff(s), own);
});

test('a library in an unexpected shape stops everything', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const wrong = [{}, null, [], { collections: [], games: {} }, { collections: [['5', 'x', true, null]], games: [] }, { collections: [], games: [[1]] }, { collections: [[1, null, true, null]], games: [] }, { collections: [[1, 'x', true, 'top']], games: [] }];
  for (const reply of wrong) {
    const before = writes(s), broken = make(s, { fetch: async (url, o) => (/library\/\d+$/.test(url) && (o.method ?? 'GET') === 'GET' ? Response.json(reply) : s.fetch(url, o)) });
    await assert.rejects(broken.connect('passphrase'), { code: 'ogs', message: /does not understand/ }, JSON.stringify(reply));
    assert.equal(writes(s), before);
  }
});

test('nothing is uploaded to a collection that did not come out private', async () => {
  let leak = false;
  const s = newSim(), db = await open(s, { fetch: async (url, o) => {
    const r = await s.fetch(url, o);
    if (leak && /collections$/.test(url)) s.state.collections.at(-1).private = false;
    return r;
  } });
  await db.put('k', 'old');
  leak = true;
  const games = s.state.games.length;
  await assert.rejects(db.put('k', 'new'), { code: 'ogs', message: /private/ });
  assert.equal(s.state.games.length, games);
  assert.equal(ours(s), 4, 'and it was taken back');
  assert.equal(await db.get('k'), 'old');
});

// Answers each look at the library with what it was `lag` milliseconds earlier.
async function lagging(s, lag) {
  const now = async () => (await s.fetch(`https://online-go.com/api/v1/library/${s.state.user.id}`, { headers: { Authorization: `Bearer ${s.token}` } })).json();
  const seen = [{ at: 0, data: await now() }];
  return async (url, options = {}) => {
    const r = await s.fetch(url, options);
    s.clock.advance(1100);
    if (r.ok) seen.push({ at: s.clock.now(), data: await now() });
    s.clock.advance(1100);
    return r.ok && /library\/\d+$/.test(url) && (options.method ?? 'GET') === 'GET' ? Response.json(seen.findLast(x => x.at <= s.clock.now() - lag).data) : r;
  };
}
test('a library that is slow to show changes gives the right value or an error', async () => {
  for (const lag of [500, 4000, 8000, 60_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(2 * 60_000);
    const slow = make(s, { fetch: await lagging(s, lag) });
    const result = await slow.connect('passphrase').then(() => slow.put('k', 'new')).then(() => 'saved', e => e);
    s.clock.advance(2 * 60_000);
    const got = await (await open(s)).get('k');
    assert.equal(got, result === 'saved' ? 'new' : 'old', `${lag}: ${result.message}`);
    if (lag < 5000) assert.equal(result, 'saved', String(lag));
  }
});

test('a delete that OGS accepts but does not carry out is reported', async () => {
  let deaf = false;
  const s = newSim(), db = await open(s, { fetch: (url, o = {}) => (deaf && o.method === 'POST' && /library\/\d+$/.test(url) ? new Response('') : s.fetch(url, o)) });
  await db.put('k', 'v');
  deaf = true;
  await assert.rejects(db.delete('k'), { code: 'ogs', message: /still shows/ });
  deaf = false;
  assert.equal(await db.delete('k'), true);
});

test('the daily number of saves stops a save before anything is written', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage }), day = new Date(s.clock.now()).toISOString().slice(0, 10);
  await db.put('k', 1);
  assert.deepEqual(usage.get().made, { day, saves: 2 }, 'set-up counts too');
  assert.equal(usage.get().bytes, 15);
  usage.set({ ...usage.get(), made: { day, saves: LIMITS.savesPerDay } });
  const before = writes(s);
  await assert.rejects(db.put('k', 2), { code: 'limit', message: /30 a day/ });
  assert.equal(writes(s), before);
  s.clock.advance(DAY);
  await db.put('k', 2);
  assert.equal(await db.get('k'), 2);
});

test('OGS says in its own words why it refused', async () => {
  const s = newSim(), db = await open(s), refuse = body => async (url, o) => (/library\/\d+$/.test(url) ? new Response(body, { status: 403 }) : s.fetch(url, o));
  await db.put('k', 1);
  await assert.rejects(make(s, { fetch: refuse('{"detail":"No scope"}') }).connect('passphrase'), { code: 'ogs', message: /\(403\)\. No scope$/ });
  await assert.rejects(make(s, { fetch: refuse('<html>Down</html>') }).connect('passphrase'), { code: 'ogs', message: /\(403\)\.$/ });
});

test('what is stored decodes with the codec alone', async () => {
  const s = newSim(), db = await open(s), { moves } = await db.put('k', 'v');
  assert.equal(game(s).sgf.match(/;[BW]\[/g).length, moves.length);
  assert.equal(decode(moves).length, Number(label(s).name.split('-').at(-1)));
});

const login = (s, more = {}) => {
  const kept = new Map(), storage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) };
  return { kept, auth: new OgsAuth({ clientId: 'app', redirect: 'http://localhost:5175/callback.html', fetch: s.fetch, storage, now: s.clock.now, ...more }) };
};

test('login uses PKCE, keeps the token in memory, notices its end and signs out', async () => {
  const s = newSim(), { auth, kept } = login(s);
  s.revoked = true; // no login yet
  assert.equal(auth.token(), null);
  assert.equal(await auth.finish(''), false);
  const address = await auth.begin(), q = new URL(address).searchParams;
  assert.equal(q.get('code_challenge_method'), 'S256'); assert.equal(q.get('scope'), 'read write');
  const { verifier } = JSON.parse([...kept.values()][0]);
  assert.ok(!address.includes(verifier));
  assert.equal(await auth.finish(new URL(s.authorise(address)).search), true);
  assert.equal(auth.token(), s.token);
  assert.equal(kept.size, 0, 'nothing is left in storage');
  const db = make(s, { getToken: () => auth.token() });
  await db.connect('passphrase');
  s.clock.advance(31 * DAY);
  assert.equal(auth.token(), null);
  await assert.rejects(db.put('k', 1), { code: 'auth' });
  const again = login(s).auth;
  await again.finish(new URL(s.authorise(await again.begin())).search);
  assert.equal(await again.signOut(), true);
  assert.equal(s.revoked, true); assert.equal(again.token(), null);
});

test('a login that was cancelled, forged or refused is not accepted', async () => {
  const s = newSim(), attempt = async change => {
    const { auth } = login(s), back = new URL(s.authorise(await auth.begin())).searchParams;
    change(back);
    await assert.rejects(auth.finish(`?${back}`));
    assert.equal(auth.token(), null);
  };
  await attempt(q => q.set('state', 'forged'));
  await attempt(q => q.set('code', 'guess'));
  await attempt(q => { q.delete('code'); q.set('error', 'access_denied'); });
  await assert.rejects(login(s, { clientId: '' }).auth.begin(), /client ID/);
  const narrow = login(s, { fetch: async () => Response.json({ access_token: 't', scope: 'read' }) }).auth;
  await assert.rejects(narrow.finish(new URL(s.authorise(await narrow.begin())).search), /permission/);
  assert.equal(narrow.token(), null);
});
