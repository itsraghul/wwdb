// Every store in src/stores and every cache in src/caches has to pass here. To add yours, put one line in STORES or CACHES.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalBackend, checkCache, checkStore } from 'worlds-worst-database';
import { cards } from 'worlds-worst-database/formats';
import { createWorld, virtualClock } from 'worlds-worst-database/simulators';
import { TrelloBackend } from 'worlds-worst-database/connectors/trello';
import { memoryStore } from 'worlds-worst-database/stores/memory';
import { webStore } from 'worlds-worst-database/stores/web';
import { folderStore } from 'worlds-worst-database/stores/folder';
import { smallCache } from 'worlds-worst-database/caches/small';
import { webCache } from 'worlds-worst-database/caches/web';

const PASS = 'correct horse';
const folder = async t => { const path = await mkdtemp(join(tmpdir(), 'wwdb-store-')); t.after(() => rm(path, { recursive: true, force: true })); return path; };
// What a browser's localStorage does.
function storage() {
  const kept = new Map();
  return { get length() { return kept.size; }, key: i => [...kept.keys()][i] ?? null, getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: k => { kept.delete(k); } };
}

// file name -> t => { store, reopen }. `reopen` opens the same data again. Leave it out if nothing else can.
const STORES = {
  memory: () => ({ store: memoryStore() }),
  web: () => { const s = storage(); s.setItem('unrelated', 'not JSON'); return { store: webStore('a', s), reopen: () => webStore('a', s) }; },
  folder: async t => { const path = join(await folder(t), 'new', 'drawer'); return { store: folderStore(path), reopen: () => folderStore(path) }; },
};
// file name -> t => cache
const CACHES = { small: () => smallCache(), web: () => webCache('a', storage()) };

test('every store and cache is tested here', async () => {
  for (const [kind, list] of [['stores', STORES], ['caches', CACHES]]) {
    const files = (await readdir(new URL(`../src/${kind}/`, import.meta.url))).map(f => f.replace(/\.js$/, ''));
    assert.deepEqual(Object.keys(list).sort(), files.sort(), `add a line for each file in src/${kind}`);
  }
});

for (const [name, make] of Object.entries(STORES)) test(`store ${name}: keeps its promises, and a whole database works on it`, async t => {
  const { store, reopen } = await make(t);
  assert.ok(await checkStore(store, { reopen }) >= 8);
  const open = async s => { const db = new LocalBackend({ format: cards, store: s }); await db.connect(PASS); return db; };
  const a = await open(store);
  await a.put('k', 'old'); await a.put('k', { name: 'Asha 😀' });
  const b = await open(reopen ? await reopen() : store);
  assert.deepEqual(await b.get('k'), { name: 'Asha 😀' });
  await b.erase();
  assert.deepEqual(await store.list(), []);
});

for (const [name, make] of Object.entries(CACHES)) test(`cache ${name}: keeps its promises, and only ever holds encrypted records`, async t => {
  const cache = await make(t);
  assert.ok(await checkCache(cache) >= 5);
  const sent = [], spy = { get: n => cache.get(n), delete: n => cache.delete(n), set: (n, text) => { sent.push(n, text, atob(text)); return cache.set(n, text); } };
  const { db, reads } = await counted(spy);
  await db.put('secret-key', 'Asha Raman');
  assert.equal(await db.get('secret-key'), 'Asha Raman');
  assert.equal(reads(), 0, 'the cache answered');
  assert.ok(sent.length);
  for (const word of ['secret-key', 'Asha', 'Raman', PASS]) assert.ok(!sent.join('\n').includes(word), word);
});

// A database that counts how often it reads a record's pieces.
async function counted(cache, store = memoryStore()) {
  let reads = 0, counting = false;
  const db = new LocalBackend({ format: cards, cache, store: { ...store, read: id => { if (counting) reads++; return store.read(id); } } });
  await db.connect(PASS);
  const get = db.get.bind(db);
  db.get = async key => { counting = true; try { return await get(key); } finally { counting = false; } };
  return { db, store, reads: () => reads };
}

test('a cache never brings back an old, deleted, damaged or swapped record', async () => {
  const cache = new Map(), { db, store, reads } = await counted(cache), other = (await counted(null, store)).db;
  await db.put('k', 'one'); await db.put('j', 'jay');
  await other.put('k', 'two'); // another window, without this cache
  assert.equal(await db.get('k'), 'two');
  assert.equal(reads(), 1);
  assert.equal(await db.get('k'), 'two');
  assert.equal(reads(), 1);

  const [[first, x], [second, y]] = [...cache].slice(-2);
  cache.set(first, y); cache.set(second, x); // each other's bytes
  assert.equal(await db.get('k'), 'two'); assert.equal(await db.get('j'), 'jay');
  assert.equal(reads(), 3);
  for (const junk of ['', '!', 'AAAA', 7, {}, [], x.slice(4), 'A' + x.slice(1)]) {
    for (const name of cache.keys()) cache.set(name, junk);
    assert.equal(await db.get('k'), 'two'); assert.equal(await db.get('j'), 'jay');
  }
  await other.delete('k');
  assert.equal(await db.get('k'), undefined);
  await db.delete('j');
  assert.equal(await db.get('j'), undefined);
  await db.put('j', 'again');
  await db.erase();
  assert.ok(![...cache.keys()].some(n => store.list().some(b => n.endsWith(b.name))));
});

test('a cache that fails is skipped, and saving never trusts it', async () => {
  const broken = { get() { throw new Error('down'); }, set: async () => { throw new Error('down'); }, delete() { throw new Error('down'); } };
  const { db } = await counted(broken);
  await db.put('k', 1); await db.put('k', 2);
  assert.equal(await db.get('k'), 2);
  assert.equal(await db.delete('k'), true);
});

test('with a cache, list() still shows damage in the store', async () => {
  const { db, store } = await counted(new Map());
  await db.put('k', 1);
  const { id } = store.list().find(b => /-/.test(b.name));
  store.write(id, { ...store.read(id), data: [] });
  assert.equal(await db.get('k'), 1); // the right value, from the cache
  assert.equal((await db.list())[0].code, 'damaged');
});

test('a platform connector takes a cache too, and asks for less', async () => {
  const requests = async cache => {
    const { sims: { trello }, clock } = createWorld({ clock: virtualClock() });
    const db = new TrelloBackend({ getToken: () => ({ key: 'sim-key', token: trello.token }), fetch: trello.fetch, now: clock.now, wait: clock.sleep, cache });
    await db.connect(PASS); await db.put('k', 'value');
    const before = trello.log.length;
    assert.equal(await db.get('k'), 'value');
    return trello.log.length - before;
  };
  assert.ok(await requests(new Map()) < await requests(null));
});

test('a store that is out of reach is reported as that, never as damage or an empty database', async () => {
  const store = memoryStore(), fail = {}, flaky = Object.fromEntries(Object.entries(store).map(([does, f]) => [does, (...args) => { if (fail[does]) throw new Error('unplugged'); return f(...args); }]));
  const open = () => { const db = new LocalBackend({ format: cards, store: flaky, title: 'the shelf' }); return db.connect(PASS).then(() => db); };
  const db = await open();
  await db.put('k', 1);
  const before = JSON.stringify(store.list());
  for (const does of ['list', 'read']) {
    fail[does] = true;
    await assert.rejects(db.get('k'), { code: 'store', message: /the shelf\. unplugged/ });
    await assert.rejects(db.list(), { code: 'store' });
    await assert.rejects(open(), { code: 'store' });
    await assert.rejects(new LocalBackend({ format: cards, store: flaky }).startOver(PASS), { code: 'store' });
    fail[does] = false;
  }
  fail.write = true;
  await assert.rejects(db.put('k', 2), { code: 'store' });
  fail.write = false;
  assert.equal(JSON.stringify(store.list()), before);
  assert.equal(await db.get('k'), 1);
  assert.throws(() => new LocalBackend({ format: cards, store: { list() {} } }), { code: 'input', message: /read\(\), write\(\), remove/ });
});

test('a folder with a half-broken file says which one, instead of losing a record quietly', async t => {
  const path = await folder(t), db = new LocalBackend({ format: cards, store: folderStore(path) });
  await db.connect(PASS); await db.put('k', 1);
  await writeFile(join(path, '0123.json'), '{"name":');
  await assert.rejects(db.get('k'), { code: 'store', message: /0123\.json is damaged/ });
});

test('the checks catch broken stores and caches', async () => {
  const store = more => { const s = memoryStore(); return { ...s, ...more(s) }; };
  const shared = new Map();
  for (const [bad, why] of [
    [store(s => ({ list: () => s.list().slice(0, 1) })), /list everything/],
    [store(s => ({ remove() {} })), /after removing/],
    [store(s => ({ read: id => { if (!s.read(id)) throw new Error('no such box'); return s.read(id); } })), /no such box/],
    [store(s => ({ write: (id, b) => s.write(id, { ...b, data: JSON.stringify(b.data).length > 1e5 ? [] : b.data }) })), /cuts off/],
    [{ list: () => [...shared].map(([id, { name }]) => ({ id, name })), read: id => shared.get(id), write: (id, b) => { shared.set(id, b); }, remove: id => { shared.delete(id); } }, /leak/],
  ]) await assert.rejects(checkStore(bad), why);
  const cache = more => { const m = new Map(); return { get: n => m.get(n), set: (n, t) => m.set(n, t), delete: n => m.delete(n), ...more(m) }; };
  for (const [bad, why] of [
    [cache(m => ({ set() {} })), /does not keep/],
    [cache(m => ({ set: (n, t) => { if (!m.has(n)) m.set(n, t); } })), /old entry/],
    [cache(m => ({ delete() {} })), /after deleting/],
    [cache(m => ({ get: () => [...m.values()].at(-1) })), /mixes up/],
  ]) await assert.rejects(checkCache(bad), why);
  assert.ok(await checkCache(new Map()));
});

test('a damaged box is an error in every store, never a record that was not there', async t => {
  const path = await folder(t), s = storage();
  const places = {
    folder: { store: folderStore(path), spoil: (id, text) => writeFile(join(path, `${id}.json`), text) },
    web: { store: webStore('a', s), spoil: (id, text) => s.setItem(`a:${id}`, text) },
  };
  for (const [name, { store, spoil }] of Object.entries(places)) {
    const db = new LocalBackend({ format: cards, store });
    await db.connect(PASS); await db.put('k', 'value');
    const { id } = (await store.list()).find(b => /-/.test(b.name)), good = JSON.stringify(await store.read(id));
    for (const text of ['null', '{}', '[]', '5', '{"name":5}', '', '{"name":"WWDB']) {
      await spoil(id, text);
      await assert.rejects(db.get('k'), { code: 'store', message: /damaged/ }, `${name}: ${text}`);
      await assert.rejects(db.list(), { code: 'store' }, `${name}: ${text}`);
    }
    await spoil(id, good);
    assert.equal(await db.get('k'), 'value');
  }
  // A store somebody else wrote may not notice, so the database looks too.
  for (const odd of [null, {}, { id: 'a' }, { id: 'a', name: null }, { name: 'WWDB x' }]) {
    const store = { ...memoryStore(), list: () => [odd] };
    await assert.rejects(new LocalBackend({ format: cards, store }).connect(PASS), { code: 'store', message: /lost its name/ }, JSON.stringify(odd));
  }
});
