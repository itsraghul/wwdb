// What other projects get when they install WWDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LocalBackend, Raid, checkFormat } from 'worlds-worst-database';
import { memoryStore } from 'worlds-worst-database/stores/memory';
import * as formats from 'worlds-worst-database/formats';

const run = promisify(execFile), ROOT = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const EXTRAS = (await Promise.all(['stores', 'caches'].map(async kind => (await readdir(join(ROOT, 'src', kind))).map(f => [kind, f.replace(/\.js$/, '')])))).flat();
const NAMES = Object.keys(formats).filter(n => formats[n].encode), PASS = 'correct horse';
const VALUE = { name: 'Asha 😀', mrr: 49 };
const everything = store => store.list().map(({ id }) => ({ id, ...store.read(id) }));

test('all thirteen formats are there, and each one passes the format check', async () => {
  assert.deepEqual(NAMES.sort(), ['cards', 'chess', 'chores', 'espresso', 'folders', 'go', 'meetings', 'pixels', 'playlist', 'quiz', 'rewards', 'scripts', 'slides']);
  for (const name of NAMES) assert.ok(await checkFormat(formats[name]) > 256, name);
});

test('the format check catches lost zeros, silent changes and anything JSON would spoil', async () => {
  const plain = { encode: b => [...b], decode: a => a };
  await checkFormat(plain);
  await assert.rejects(checkFormat({ ...plain, decode: a => a.slice(a.findIndex(b => b)) }), /gave back/);
  await assert.rejects(checkFormat({ ...plain, encode: b => [...b].map(x => Math.min(x, 254)) }), /gave back/);
  await assert.rejects(checkFormat({ encode: b => new Map([...b].entries()), decode: m => [...m.values()] }), /threw/);
});

for (const name of NAMES) test(`${name}: a local database saves, reopens, updates and deletes, and refuses damage`, async () => {
  const store = memoryStore(), open = async () => { const db = new LocalBackend({ format: formats[name], store }); await db.connect(PASS); return db; };
  const a = await open();
  const { disguise } = await a.put('cus_1', { ...VALUE, mrr: 1 });
  assert.ok(disguise);
  await a.put('cus_1', VALUE); await a.put('other', '');
  assert.ok(!JSON.stringify(everything(store)).includes('Asha'));
  const b = await open();
  assert.deepEqual(await b.get('cus_1'), VALUE);
  assert.equal(await b.get('nope'), undefined);
  assert.equal(await b.delete('other'), true);
  assert.deepEqual((await b.list()).map(r => r.key), ['cus_1']);
  await assert.rejects(new LocalBackend({ format: formats[name], store }).connect('wrong'), { code: 'passphrase' });

  // One record's disguise put in place of another's reads perfectly well, so only the encryption can tell.
  await b.put('cus_2', { ...VALUE, mrr: 50 });
  const [x, y] = everything(store).filter(c => /-/.test(c.name));
  store.write(x.id, { ...x, data: y.data }); store.write(y.id, { ...y, data: x.data });
  for (const key of ['cus_1', 'cus_2']) await assert.rejects(b.get(key), { code: 'damaged' });
  store.write(x.id, { ...x, data: null }); store.write(y.id, y);
  assert.equal((await b.list()).filter(r => r.code === 'damaged').length, 1);
  await b.erase();
  assert.deepEqual(store.list(), []);
});

test('a record too big for the format is refused before anything is written', async () => {
  const store = memoryStore(), db = new LocalBackend({ format: formats.go, store });
  await db.connect(PASS);
  const before = JSON.stringify(everything(store));
  await assert.rejects(db.put('k', 'x'.repeat(200)), { code: 'limit' });
  assert.equal(JSON.stringify(everything(store)), before);
  await db.put('k', 'x'.repeat(200 - 29 - '{"k":"k","v":""}'.length)); // exactly full
});

test('a format that loses data never gets as far as a saved record', async () => {
  const db = new LocalBackend({ format: { encode: b => [...b].slice(1), decode: a => a } });
  await assert.rejects(db.connect(PASS), /did not return the same pieces/);
  assert.throws(() => new LocalBackend({}), { code: 'input' });
});

test('RAID works across local databases', async () => {
  const platforms = await Promise.all(['chess', 'cards', 'quiz'].map(async (name, i) => {
    const db = new LocalBackend({ format: formats[name], title: name });
    await db.connect(PASS);
    return { code: 'abc'[i], name, limits: db.limits, db };
  }));
  const raid = new Raid({ platforms: () => platforms });
  await raid.put('cus_1', VALUE, { mode: 'parity', on: ['a', 'b', 'c'] });
  platforms[1].db = null;
  assert.deepEqual((await raid.get('cus_1')).value, VALUE);
});

test('the package holds every file its entry points load, and only connectors that may be shared', async () => {
  const { stdout } = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, maxBuffer: 1e7 });
  const packed = new Set(JSON.parse(stdout)[0].files.map(f => f.path)), seen = new Set(), queue = [...Object.values(pkg.exports).filter(p => !p.includes('*')).map(p => p.slice(2)), ...EXTRAS.map(([kind, name]) => `src/${kind}/${name}.js`)];
  for (const file of queue) {
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(packed.has(file), `${file} is not in the package`);
    if (file.endsWith('.js')) for (const [, name] of (await readFile(join(ROOT, file), 'utf8')).matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gm)) {
      if (name.startsWith('.')) queue.push(posix.join(posix.dirname(file), name)); else assert.ok(name.startsWith('node:') || name in pkg.dependencies, name);
    }
  }
  // Lichess, Online-Go, Visualizer and Habitica have not been asked yet, and YouTube is paused.
  assert.deepEqual([...packed].filter(f => /^apps\/(lichess|ogs|visualizer|habitica|youtube)\//.test(f)), []);
  for (const [kind, name] of EXTRAS) await import(`${pkg.name}/${kind}/${name}`);
  for (const entry of Object.keys(pkg.exports)) if (!/\.json$|\*$/.test(entry) && entry !== './contract') await import(pkg.name + entry.slice(1));
});

test('the examples run', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'wwdb-example-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const example = async name => (await run(process.execPath, [join(ROOT, 'examples', name)], { cwd })).stdout;
  assert.match(await example('sock-drawer.mjs'), /nothing yet[^]*Read back: \{ name: 'Asha'/);
  assert.match(await example('sock-drawer.mjs'), /Already in the drawer: \{ name: 'Asha'/);
  assert.match(await example('practice-trello.mjs'), /shuffled decks[^]*Read back: \{ name: 'Asha'/);
});
