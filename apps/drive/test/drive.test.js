// Runs against a simulator written from Google's documentation, never the real Google Drive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DriveBackend, LIMITS } from '../src/drive-backend.js';
import { driveSim, TOO_FAST } from '../../../sim/drive.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';

const newSim = options => driveSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new DriveBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const RECORD = /^WWDB [0-9a-f]{24}-/, DRIVE = 'https://www.googleapis.com/drive/v3/files', FOLDER = 'application/vnd.google-apps.folder';
// What the user made, and the spreadsheet of the Sheets connector.
const ownStuff = s => structuredClone(s.state.files.filter(f => !f.byApp || f.id === 'wwdbSpreadsheet'));
const file = (s, id) => s.state.files.find(f => f.id === id);
const live = s => s.view().filter(c => /^WWDB /.test(c.name)).map(c => file(s, c.id));
const records = s => live(s).filter(f => RECORD.test(f.name));
const inside = (s, f) => s.state.files.filter(c => c.parent === f.id).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const DAY = 86_400_000, MOST = 90; // far more requests than one small save sends

contract('Google Drive', { sim: newSim, make, big: 200, ownStuff });

// Changes what Google answers on the way back.
const rewrite = (s, matches, change) => async (url, options = {}) => {
  const r = await s.fetch(url, options);
  if (!r.ok || !matches(String(url), options.method ?? 'GET')) return r;
  const data = await r.json();
  change(data);
  return Response.json(data);
};
const search = url => new URL(url).searchParams.get('q') ?? '';
const isList = url => search(url).includes('WWDB');

test('a save is one folder, one request for each small folder in it, and a new name', async () => {
  const s = newSim(), db = await open(s), before = s.log.length;
  const { url, folders } = await db.put('k', 'hello');
  const [f] = records(s), small = inside(s, f), sent = s.log.slice(before).filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(f.id, 'ID')}`);
  assert.equal(url, `https://drive.google.com/drive/folders/${f.id}`);
  assert.equal(small.length, Math.floor(('{"k":"k","v":"hello"}'.length + 29) / 6) + 1);
  assert.deepEqual(sent, [...Array(small.length + 1).fill('POST /drive/v3/files'), 'PATCH /drive/v3/files/ID']);
  const date = ms => new Date(ms).toISOString();
  assert.deepEqual(small.map(c => ({ name: c.name, created: date(c.createdTime), modified: date(c.modifiedTime) })), folders);
  assert.ok(small.every(c => c.mimeType === FOLDER));
});

test('a 100-byte record is 22 folders, and a full one is 48', async () => {
  for (const [plain, count] of [[100, 22], [LIMITS.recordBytes, 48]]) {
    const s = newSim();
    let longest = 0;
    const db = await open(s, { fetch: (url, o) => { longest = Math.max(longest, String(url).length); return s.fetch(url, o); } });
    const value = 'x'.repeat(plain - JSON.stringify({ k: 'k', v: '' }).length);
    await db.put('k', value);
    assert.equal(inside(s, records(s)[0]).length, count);
    assert.equal(await db.get('k'), value);
    await db.delete('k');
    assert.ok(longest < 2048, `an address of ${longest} characters`);
  }
  const db = await open(newSim());
  await assert.rejects(db.put('k', 'x'.repeat(LIMITS.recordBytes)), { code: 'limit' });
});

test('every change to a small folder counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const clean = JSON.stringify(s.state), now = s.clock.now(), swap = (a, b, key) => { [a[key], b[key]] = [b[key], a[key]]; };
  const cases = {
    'renamed': c => { c[2].name = 'Taxes'; },
    'renamed and back, which changes its date': c => { c[2].modifiedTime = now; },
    'numbers swapped': c => { swap(c[2], c[3], 'name'); },
    'created dates swapped': c => { swap(c[2], c[3], 'createdTime'); },
    'modified dates swapped': c => { swap(c[2], c[3], 'modifiedTime'); },
    'created a second later': c => { c[2].createdTime += 1000; },
    'modified a second later': c => { c[2].modifiedTime += 1000; },
    'the first one binned': c => { c[0].binned = true; },
    'the last one binned': c => { c.at(-1).binned = true; },
    'moved out of the folder': c => { c[2].parent = 'root'; },
    'moved into the one next to it': c => { c[2].parent = c[3].id; },
    'all moved out': c => { for (const f of c) f.parent = 'root'; },
    'one copied in from another record': (c, other) => { other[2].parent = c[2].parent; },
    'swapped with one of another record': (c, other) => { swap(c[2], other[2], 'parent'); },
    'not a folder': c => { c[2].mimeType = 'text/plain'; },
    'the spreadsheet of the Sheets connector moved in': c => { file(s, 'wwdbSpreadsheet').parent = c[2].parent; },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    s.state = JSON.parse(clean);
    hurt(inside(s, records(s)[0]), inside(s, live(s).find(f => /cover/.test(f.name))));
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  s.state = JSON.parse(clean);
  assert.equal(await db.get('k'), 'v');
});

test('a database keeps working when its folders are tidied away, and when they hold files WWDB cannot see', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  for (const f of live(s)) f.parent = 'myOwnFolder'; // the user moved them into a folder of their own
  file(s, 'myOwnPhoto').parent = records(s)[0].id;
  assert.equal(await db.get('k'), 'v');
  assert.equal(await (await open(s)).get('k'), 'v');
});

test('a folder holding something else that WWDB can see is never put in the bin', async () => {
  // Straight inside, or in one of the small folders, early and late in the list.
  const places = { inside: f => f.id, 'in the first small folder': (f, s) => inside(s, f)[0].id, 'in the last small folder': (f, s) => inside(s, f).at(-1).id };
  for (const [what, place] of Object.entries(places)) {
    const s = newSim(), db = await open(s);
    await db.put('other', 1); await db.put('k', 'x'.repeat(200)); // 'k' last, so that erase would reach 'other' first
    const f = live(s).at(-1), sheet = file(s, 'wwdbSpreadsheet'), refused = { code: 'drive', message: new RegExp(`"${f.name}".*"${sheet.name}"`) };
    sheet.parent = place(f, s);
    const binned = () => s.state.files.filter(f => f.binned).length;
    await assert.rejects(db.delete('k'), refused, what);
    await assert.rejects(db.forget(f.name.slice(5, 29)), refused, what);
    await assert.rejects(db.erase(), refused, what);
    assert.equal(binned(), 0, 'erase removes nothing at all if it has to refuse');
    // A save still works, keeps the old folder, and says so.
    s.clock.advance(5000);
    assert.match((await db.put('k', 'new')).warning, refused.message);
    assert.equal(await db.get('k'), 'new');
    assert.ok(!f.binned && !sheet.binned);
    sheet.parent = 'root';
    await db.erase();
    assert.deepEqual(live(s), []);
  }
});

test('a record dragged into the folder of another record is not binned with it', async () => {
  const s = newSim(), db = await open(s);
  await db.put('outer', 1); s.clock.advance(5000); await db.put('inner', 2);
  const [outer, inner] = records(s);
  inner.parent = outer.id;
  assert.equal(await db.get('inner'), 2);
  await assert.rejects(db.delete('outer'), { code: 'drive', message: new RegExp(inner.name) });
  assert.equal(await db.get('inner'), 2);
  inner.parent = 'root';
  await db.delete('outer');
  assert.equal(await db.get('inner'), 2);
});

test('damaged small folders can still be removed, and only the bin is ever used', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [f] = records(s), small = inside(s, f);
  small[1].name = 'Taxes'; small[2].modifiedTime = s.clock.now(); small[3].binned = true;
  const title = f.name.slice(5, 29);
  // The known gap: a file WWDB can't see goes to the bin with the folder. It is still there, and comes back with it.
  const photo = file(s, 'myOwnPhoto');
  photo.parent = f.id;
  assert.equal(await db.forget(title), true);
  assert.deepEqual([f.binned, photo.binned, s.state.files.includes(photo)], [true, false, true]);
  await db.erase();
  assert.ok(s.log.every(r => r.method !== 'DELETE'));
});

test("someone else's folder with one of our names is never touched", async () => {
  const s = newSim(), old = Math.floor((s.clock.now() - 3 * DAY) / 1000).toString(36);
  // Visible to the app, as if the user had opened it with WWDB once.
  for (const [i, name] of ['WWDB cover 00000000', `WWDB writing 00000001 ${old}`].entries()) s.state.files.push({ ...structuredClone(file(s, 'myOwnFolder')), id: `theirs${i}`, name, byApp: true, ownedByMe: false });
  const theirs = () => structuredClone(s.state.files.filter(f => f.id.startsWith('theirs'))), before = theirs(), db = await open(s);
  await db.put('k', 1); await db.put('k', 2); await db.erase();
  assert.deepEqual(theirs(), before);
});

test('an unclear or incomplete list stops everything before a write', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const before = writes(s);
  for (const [change, message] of [[d => { for (const f of d.files) delete f.ownedByMe; }, /who owns/], [d => { d.incompleteSearch = true; }, /every folder/]]) {
    await assert.rejects(make(s, { fetch: rewrite(s, isList, change) }).connect('passphrase'), { code: 'drive', message });
  }
  assert.equal(writes(s), before);
});

test('long lists are read to the last page', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [cover, record] = [live(s).find(f => /cover/.test(f.name)), records(s)[0]];
  for (let i = 0; i < 1200; i++) s.state.files.push({ ...structuredClone(cover), id: `0${i}`, name: 'WWDB holiday' });
  const from = s.log.length;
  assert.equal(await db.get('k'), 'v');
  assert.equal(s.log.slice(from).filter(r => r.path === '/drive/v3/files').length, 8, 'three pages, one of them empty, read twice to be sure, and two for the record');
  assert.ok(record.id > cover.id || cover.id > '01199');
  assert.equal(await (await open(s)).get('k'), 'v');
});

// Found by scripts/soak.mjs in the Google Forms connector, which lists its files the same way.
test('a folder binned while the list is being read never hides another record', async () => {
  const names = Array.from({ length: 6 }, (_, i) => `k${i}`), s = newSim(), a = await open(s);
  for (const name of names) { s.clock.advance(DAY); await a.put(name, name); }
  const kept = JSON.stringify(s.state);
  for (const binned of names.keys()) {
    s.state = JSON.parse(kept);
    let pages = 0, armed = false;
    const b = await open(s, { fetch: async (url, o) => {
      const r = await s.fetch(url, o);
      if (armed && isList(url) && ++pages === 1) records(s)[binned].binned = true;
      return r;
    } });
    armed = true;
    const values = [];
    for (const name of names) values.push(await b.get(name));
    assert.ok(pages > 1, 'the list had several pages');
    assert.deepEqual(values.map((v, i) => v === undefined ? i : null).filter(i => i !== null), [binned], `only the binned record is gone, binned ${binned}`);
  }
});
test('a list in which something disappears every time gives an error, not a missing record', async () => {
  const s = newSim(), a = await open(s);
  for (const name of ['k0', 'k1', 'k2']) { s.clock.advance(DAY); await a.put(name, name); }
  let n = 0;
  const before = writes(s), c = make(s, { fetch: rewrite(s, isList, d => { d.files.push({ id: `new${n++}`, name: 'WWDB holiday', ownedByMe: true }); }) });
  await assert.rejects(c.connect('passphrase'), { code: 'drive', message: /kept changing/ });
  assert.equal(writes(s), before);
  assert.equal(await a.get('k0'), 'k0');
});
// Found by scripts/soak.mjs: two other windows saving at once made the list different each time.
test('a list that only gains folders and new names counts as holding still', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'v');
  let n = 0;
  const b = await open(s, { fetch: async (url, o) => {
    if (isList(url)) s.state.files.push({ ...structuredClone(file(s, 'wwdbSpreadsheet')), id: `0${n++}`, name: 'WWDB holiday', mimeType: FOLDER });
    return s.fetch(url, o);
  } });
  assert.equal(await b.get('k'), 'v');
});
test('a folder listed on two pages counts once', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'v');
  let first = null;
  const b = await open(s, { fetch: rewrite(s, () => true, d => {
    if (!d.files) return;
    if (d.nextPageToken) first = d.files; else if (first) { d.files.unshift(...first); first = null; }
  }) });
  assert.equal(await b.get('k'), 'v');
});

test('folders in the bin do not count, and a restored old version never wins', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  const [old] = records(s);
  s.clock.advance(5000);
  await db.put('k', 'new');
  assert.equal(old.binned, true, 'the old version went to the bin, not away for good');
  old.binned = false;
  assert.equal(await db.get('k'), 'new');
  await db.put('k', 'newer');
  assert.deepEqual([old.binned, records(s).length, await db.get('k')], [true, 1, 'newer']);
  // Taken out of the bin after a delete, a record is whole again.
  const [last] = records(s);
  await db.delete('k');
  assert.equal(await db.get('k'), undefined);
  last.binned = false;
  assert.equal(await db.get('k'), 'newer');
});

test("each of Google's refusals is told apart", async () => {
  const s = newSim(), waits = [];
  await (await open(s)).put('k', 'old');
  // Refuses the first `times` writes.
  const refuse = (answer, times) => (url, o = {}) => (o.method ?? 'GET') === 'GET' || times-- <= 0 ? s.fetch(url, o) : Promise.resolve(answer());
  const attempt = async (answer, times = Infinity) => {
    waits.length = 0;
    s.clock.advance(DAY);
    const db = make(s, { fetch: refuse(answer, times), onWait: ms => waits.push(ms) });
    await db.connect('passphrase');
    const result = await db.put('k', 'new').then(() => 'saved', e => e), plain = await open(s);
    assert.equal(await plain.get('k'), result === 'saved' ? 'new' : 'old');
    if (result === 'saved') { s.clock.advance(5000); await plain.put('k', 'old'); }
    return result;
  };
  for (const answer of TOO_FAST) {
    assert.equal(await attempt(answer, 1), 'saved');
    assert.deepEqual(waits, [60_000]);
    assert.equal((await attempt(answer)).code, 'limit');
  }
  const drive403 = reason => () => Response.json({ error: { code: 403, message: `Because ${reason}`, errors: [{ domain: 'global', reason }] } }, { status: 403 });
  for (const [reason, code, message] of [['dailyLimitExceeded', 'limit', /no quota left/], ['insufficientPermissions', 'auth', /permission/], ['storageQuotaExceeded', 'drive', /Because storageQuotaExceeded/], ['accessNotConfigured', 'drive', /Because accessNotConfigured/]]) {
    const e = await attempt(drive403(reason));
    assert.equal(e.code, code, reason); assert.match(e.message, message);
    assert.deepEqual(waits, [], `${reason} is not retried`);
  }
});

test('if Google changes or ignores a date, nothing is saved', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  const without = { 'createdTime ignored': b => { delete b.createdTime; delete b.modifiedTime; }, 'modifiedTime ignored': b => { delete b.modifiedTime; }, 'rounded to a minute': b => { b.modifiedTime = b.modifiedTime.replace(/:\d\d\.000Z/, ':00.000Z'); } };
  for (const [what, change] of Object.entries(without)) {
    s.clock.advance(DAY);
    const odd = await open(s, { fetch: (url, o = {}) => {
      if (o.method !== 'POST') return s.fetch(url, o);
      const body = JSON.parse(o.body);
      if (body.modifiedTime) change(body);
      return s.fetch(url, { ...o, body: JSON.stringify(body) });
    } });
    await assert.rejects(odd.put('k', 'new'), { code: 'drive', message: /Nothing was saved/ }, what);
    assert.equal(await db.get('k'), 'old');
    assert.equal(live(s).length, 2);
  }
});

test('a missing permission and an ended login are explained', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const { scopes } = s;
  s.scopes = [];
  await assert.rejects(make(s).connect('passphrase'), { code: 'auth', message: /permission/ });
  await assert.rejects(db.get('k'), { code: 'auth', message: /permission/ });
  s.scopes = scopes;
  assert.equal(await db.get('k'), 'v');
  // The login ends at each write of a save. Nothing changes, and the next login can finish the job.
  let saved = 0;
  for (let after = 0; after < 14; after++) {
    s.clock.advance(5000);
    let left = after, on = false;
    const ending = await open(s, { fetch: (url, o = {}) => { if (on && (o.method ?? 'GET') !== 'GET' && left-- <= 0) s.revoked = true; return s.fetch(url, o); } });
    on = true;
    const result = await ending.put('k', `v${after}`).then(r => r, e => e);
    s.revoked = false;
    const now = await db.get('k');
    if (result instanceof Error) { assert.equal(result.code, 'auth', result.stack); assert.equal(now, 'v'); }
    else { saved++; assert.equal(now, `v${after}`); s.clock.advance(5000); await db.put('k', 'v'); }
  }
  assert.ok(saved > 0 && saved < 14, `${saved} saved`);
});

test('a connection dropped at any request leaves the old value or the new one, and says which is possible', async () => {
  for (const trouble of ['drop', 'drop after', 500]) for (let at = 0; ; at++) {
    assert.ok(at < MOST);
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(5000);
    const from = s.log.length;
    s.fail(...Array(at).fill(null), trouble);
    const result = await db.put('k', 'new').then(r => r, e => e), requests = s.log.length - from;
    s.fail();
    const what = `${trouble} at request ${at}: ${result.message ?? 'saved'}`, now = await db.get('k');
    if (!(result instanceof Error)) assert.equal(now, 'new', what);
    else if (/Nothing was saved/.test(result.message)) assert.equal(now, 'old', what);
    else { assert.match(result.message, /Refresh the list/, what); assert.ok(['old', 'new'].includes(now), what); }
    // Whatever happened, the next save works, and a day later nothing is left behind.
    s.clock.advance(2 * DAY);
    await db.put('k', 'after');
    assert.equal(await db.get('k'), 'after', what);
    assert.deepEqual([live(s).length, records(s).length], [2, 1], what);
    if (at >= requests) break;
  }
});

test('two windows never lose a save without saying so', async () => {
  const s = newSim(), a = await open(s), b = await open(s);
  await a.put('k', 'start');
  s.clock.advance(5000);
  // Window b saves the same record in the middle of a's save, at each of its requests in turn.
  for (let at = 0; ; at++) {
    assert.ok(at < MOST);
    let n = 0, other = null, on = false, renamed = false, looks = 0;
    const slow = await open(s, { fetch: async (url, o = {}) => {
      if (on && n++ === at) { on = false; other = await b.put('k', `b${at}`).then(() => 'saved', e => e.code); }
      // a's save is confirmed once it has looked at the list after its rename.
      if (other === null) { if (renamed && !isList(url)) looks++; if (o.method === 'PATCH' && url.endsWith('id,name')) renamed = true; }
      return s.fetch(url, o);
    } });
    on = true;
    const mine = await slow.put('k', `a${at}`).then(() => 'saved', e => e.code);
    if (other === null) { assert.ok(at > 20, 'every request had its turn'); break; }
    s.clock.advance(5000);
    const now = await a.get('k');
    assert.ok([mine, other].includes('saved'), `${at}: ${mine}, ${other}`);
    if (mine === 'saved' && other === 'saved') { if (looks > 0) assert.equal(now, `b${at}`, 'b came after'); else assert.ok([`a${at}`, `b${at}`].includes(now)); }
    else assert.equal(now, mine === 'saved' ? `a${at}` : `b${at}`, `${at}: ${mine}, ${other}`);
    if (mine !== 'saved') assert.equal(mine, 'conflict');
    assert.equal(records(s).length, 1);
  }
});

test('a database erased in the middle of a save leaves nothing behind, and the save does not claim to have worked', async () => {
  for (let at = 0, fired = true; fired; at++) {
    assert.ok(at < MOST);
    const s = newSim(), a = await open(s), b = await open(s);
    await a.put('k', 'old');
    s.clock.advance(5000);
    let n = 0, on = false, left = [];
    fired = false;
    const slow = await open(s, { fetch: async (url, o) => { if (on && n++ === at) { on = false; fired = true; await b.erase(); left = records(s); } return s.fetch(url, o); } });
    on = true;
    const result = await slow.put('k', 'new').then(r => r, e => e);
    if (!fired) { assert.ok(at > 20); break; }
    assert.deepEqual(left, []);
    // Only once the save was confirmed, while the old copy is being removed, may an erase come after it.
    if (result instanceof Error) assert.ok(['conflict', 'missing'].includes(result.code), `request ${at}: ${result.stack}`);
    else assert.ok(s.state.files.some(f => f.binned && RECORD.test(f.name) && result.url.endsWith(f.id)), `request ${at}`);
    const names = live(s).map(f => f.name);
    assert.ok(names.every(name => /^WWDB writing /.test(name)), `request ${at} left ${names}`);
  }
});

test('a record deleted in another window while it is read is gone, not damaged', async () => {
  for (let at = 0, fired = true; fired; at++) {
    assert.ok(at < MOST);
    const s = newSim(), a = await open(s);
    await a.put('k', 'v');
    let n = 0, on = false;
    fired = false;
    const b = await open(s, { fetch: async (url, o) => { if (on && n++ === at) { on = false; fired = true; await a.delete('k'); } return s.fetch(url, o); } });
    on = true;
    assert.ok([undefined, 'v'].includes(await b.get('k')), `request ${at}`);
  }
});

test('two windows setting up at once end up with one database', async () => {
  const s = newSim(), results = await Promise.allSettled([make(s), make(s), make(s)].map(async (db, i) => { await db.connect('passphrase'); await db.put(`k${i}`, i); return db; }));
  assert.ok(results.every(r => r.status === 'fulfilled' || r.reason.code === 'conflict'), JSON.stringify(results));
  assert.ok(live(s).filter(f => /cover/.test(f.name)).length <= 1);
  const db = await open(s).catch(e => { assert.equal(e.code, 'conflict'); s.clock.advance(3600_000); return open(s); });
  for (const [i, r] of results.entries()) if (r.status === 'fulfilled') assert.equal(await db.get(`k${i}`), i);
});

test('searches that are slow to show a save give the right value or an error', async () => {
  for (const lag of [1000, 2500, 20_000, 50_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(60_000);
    const seen = [{ at: 0, files: structuredClone(s.state.files) }];
    // Each search for records, or from 20 seconds on only that, shows the folders as they were `lag` milliseconds earlier.
    const slow = await open(s, { fetch: async (url, o) => {
      const real = s.state.files;
      if (lag < 20_000 ? search(url) : isList(url)) s.state.files = structuredClone(seen.findLast(x => x.at <= s.clock.now() - lag).files);
      try { return await s.fetch(url, o); }
      finally { s.state.files = real; seen.push({ at: s.clock.now(), files: structuredClone(real) }); }
    } });
    const result = await slow.put('k', 'new').then(() => 'saved', e => e.message);
    if (lag < 30_000) assert.equal(result, 'saved'); else assert.match(result, /does not show the save yet/);
    s.clock.advance(60_000);
    assert.equal(await (await open(s)).get('k'), 'new', String(lag));
  }
});

test('a folder that a search does not know yet is not mistaken for one that is gone', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [f] = records(s), unknown = () => Response.json({ error: { code: 404, message: 'File not found: .', errors: [{ domain: 'global', reason: 'notFound' }] } }, { status: 404 });
  const behind = await open(s, { fetch: (url, o) => search(url).includes(`'${f.id}' in parents`) ? unknown() : s.fetch(url, o) });
  await assert.rejects(behind.delete('k'), { code: 'drive', message: /did not remove it/ });
  assert.equal(await db.get('k'), 'v');
  f.binned = true;
  assert.equal(await behind.delete('k'), false);
});

test('starting over removes a database that cannot be opened, and only that', async () => {
  const s = newSim(), mine = ownStuff(s), db = await open(s);
  await db.put('k', 'v');
  await assert.rejects(make(s).startOver('passphrase'), { code: 'conflict' });
  live(s).find(f => /cover/.test(f.name)).binned = true;
  await assert.rejects(make(s).connect('passphrase'), e => e.code === 'damaged' && e.startOver);
  const again = make(s);
  await again.startOver('passphrase');
  assert.deepEqual(await again.list(), []);
  assert.equal(live(s).length, 1);
  assert.deepEqual(ownStuff(s), mine);
});
