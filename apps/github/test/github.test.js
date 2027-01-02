// Runs against a simulator written from GitHub's documentation, never the real GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubBackend, LIMITS } from '../src/github-backend.js';
import { githubSim, filesOf, pushTo, primary, secondary } from '../../../sim/github.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';

const REPO = 'sim-user/wwdb-data', API = 'https://api.github.com', GIT = `${API}/repos/${REPO}/git`;
const OURS = /^refs\/heads\/wwdb-[0-9a-f]{16}-(writing_[0-9a-f]{8}_[0-9a-z]+|cover_[0-9a-f]{8}|[0-9a-f]{24}-\d+-[0-9a-f]{8}-\d+)$/;
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR, MOST = 60; // far more requests than one save sends

const newSim = options => githubSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new GitHubBackend({ repo: REPO, getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const repo = s => s.state.repos[0];
const branches = s => Object.keys(repo(s).refs).filter(r => OURS.test(r));
const named = (s, pattern) => branches(s).filter(r => pattern.test(r));
const records = s => named(s, /-[0-9a-f]{24}-/);
const writes = s => s.log.filter(r => r.method !== 'GET').length;
// Everything in the repository that isn't on one of WWDB's branches, and the other repositories.
const ownStuff = s => structuredClone([Object.entries(repo(s).refs).filter(([r]) => !OURS.test(r)), s.state.repos.slice(1)]);
const addFile = (s, ref, file) => pushTo(repo(s), ref, [...filesOf(repo(s), ref), file], s.clock.now());

// The contract looks for the names WWDB gives its containers. A branch can't hold spaces, so this shows them the way
// the connector's documentation says they are written.
const contractSim = options => {
  const s = newSim(options), { view } = s;
  s.view = () => view().map(b => ({ ...b, name: OURS.test(b.id) ? `WWDB ${OURS.exec(b.id)[1].replaceAll('_', ' ')}` : b.name }));
  return s;
};
contract('GitHub', { sim: contractSim, make, big: 150, ownStuff });
contract('GitHub, two branches to a page', { sim: () => contractSim({ limits: { page: 2 } }), make, big: 150, ownStuff });

test('a save is six writes, a second apart, and says nothing about the data', async () => {
  const s = newSim(), at = [], db = await open(s, { fetch: (url, o) => { if (o.method !== 'GET') at.push(s.clock.now()); return s.fetch(url, o); } }), before = s.log.length;
  at.length = 0;
  const { url, files, warning } = await db.put('k', 'hello');
  const [ref] = records(s), sent = s.log.slice(before).filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(`/repos/${REPO}/git/`, '').replace(/wwdb-.*-writing_.*/, 'WRITING')}`);
  assert.deepEqual(sent, ['POST blobs', 'POST trees', 'POST commits', 'POST refs', 'POST refs', 'DELETE refs/heads/WRITING']);
  assert.ok(at.every((t, i) => !i || t - at[i - 1] >= SECOND));
  assert.equal(warning, undefined);
  assert.equal(url, `https://github.com/${REPO}/tree/${ref.slice('refs/heads/'.length)}`);
  assert.deepEqual(filesOf(repo(s), ref).map(({ path, mode }) => ({ path, mode })), files);
  assert.equal(files.length, ('{"k":"k","v":"hello"}'.length + 29 + 4) * 8);
  const commit = repo(s).commits[repo(s).refs[ref]];
  assert.deepEqual([commit.message, commit.parents], ['Update file permissions', []]);
  assert.equal(branches(s).length, 2, 'the cover and the record, and no temporary names');
});

test('a 100-byte record is 1,064 files, and a full one stays inside what GitHub recommends', async () => {
  for (const [plain, count] of [[100, 1064], [LIMITS.recordBytes, 1864]]) {
    const s = newSim(), value = 'x'.repeat(plain - JSON.stringify({ k: 'k', v: '' }).length);
    let largest = 0;
    const db = await open(s, { fetch: (url, o = {}) => { largest = Math.max(largest, o.body?.length ?? 0); return s.fetch(url, o); } });
    const { files } = await db.put('k', value);
    assert.equal(files.length, count);
    assert.ok(count < 3000 && largest < 250_000, `${largest} bytes`);
    assert.equal(await db.get('k'), value);
  }
  await assert.rejects((await open(newSim())).put('k', 'x'.repeat(LIMITS.recordBytes)), { code: 'limit' });
});

test('only an owner/name is accepted as the repository', () => {
  const s = newSim();
  for (const bad of [undefined, null, '', 'name', 'a/b/c', 'https://github.com/a/b', 'a/..', 'a/.', 'a/b?x', 'a/b#', 'a /b', '../b', 'a/b%2fc', 'a/b.git', '-a/b', { toString: () => 'a/b' }]) assert.throws(() => make(s, { repo: bad }), { code: 'input' }, String(bad));
  for (const good of ['a/b', 'A-b/c.d_e-f', 'name_corp/x']) assert.ok(make(s, { repo: good }));
});

test('a repository that is public, missing, renamed, forked, archived or empty is refused before anything is written', async () => {
  const cases = [
    [s => { repo(s).private = false; }, /is public/],
    [s => { s.state.allowed = []; }, /does not show/],
    [s => { repo(s).fork = true; }, /is a fork/],
    [s => { repo(s).archived = true; }, /is archived/],
    [s => { repo(s).refs = {}; }, /Add a README/],
  ];
  for (const [change, message] of cases) {
    const s = newSim();
    change(s);
    await assert.rejects(open(s), { code: 'github', message });
    assert.equal(writes(s), 0, String(message));
  }
  // An answer that doesn't say is not taken to mean private. A redirect shows up as another name.
  for (const [change, message] of [[d => { delete d.private; }, /is public/], [d => { d.full_name = 'sim-user/other'; }, /now called sim-user\/other/]]) {
    const s = newSim(), fetch = async (url, o) => { const r = await s.fetch(url, o); if (!String(url).endsWith(REPO)) return r; const d = await r.json(); change(d); return Response.json(d); };
    await assert.rejects(open(s, { fetch }), { code: 'github', message });
    assert.equal(writes(s), 0);
  }
  await open(newSim(), { repo: 'Sim-User/WWDB-Data' }); // GitHub's names are not case sensitive
});

test('nothing more is saved once the repository has been made public or archived', async () => {
  for (const [change, message] of [[r => { r.private = false; }, /is public/], [r => { r.archived = true; }, /is archived/]]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    const before = writes(s);
    change(repo(s));
    await assert.rejects(db.put('k', 'new'), { code: 'github', message });
    assert.equal(writes(s), before);
    assert.equal(await db.get('k'), 'old');
  }
});

test("the user's branches are never touched, however close their names come", async () => {
  const s = newSim(), refs = repo(s).refs, main = refs['refs/heads/main'], box = 'a'.repeat(16), hash = 'b'.repeat(24);
  const close = ['wwdb-', `wwdb-${box}`, `wwdb-${box}-cover_0123abc`, `wwdb-${box}-cover_0123abcd2`, `wwdb-${box}-cover-0123abcd`, `wwdb-${box}0-cover_0123abcd`, `wwdb-${box}-${hash}-1-0123abcd`, `wwdb-${box}-writing_0123abcd_`, `wwdb-${box}-writing_0123ABCD_1`, `WWDB-${box}-cover_0123abcd`, `x-wwdb-${box}-cover_0123abcd`];
  for (const name of close) refs[`refs/heads/${name}`] = main;
  refs[`refs/tags/wwdb-${box}-cover_0123abcd`] = main;
  const own = () => Object.keys(refs).filter(r => !OURS.test(r)), before = own(), db = await open(s);
  await db.put('k', 1); await db.put('k', 2); await db.delete('k'); await db.erase();
  assert.deepEqual(own(), before);
  assert.ok(s.log.filter(r => r.method === 'DELETE').every(r => OURS.test(r.path.split('/git/')[1])));
});

test('every change to the files on a branch counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [ref] = records(s), kept = JSON.stringify(s.state), flip = f => ({ ...f, mode: f.mode === '100755' ? '100644' : '100755' });
  const cases = {
    'a file made runnable or not': f => f.with(40, flip(f[40])),
    'the first removed': f => f.slice(1),
    'the last removed': f => f.slice(0, -1),
    'eight removed': f => f.slice(0, -8),
    'all but one removed': f => f.slice(0, 1),
    'a file added': f => [...f, { path: 'notes.txt', mode: '100644', content: 'hi' }],
    'an empty file added': f => [...f, { path: 'zzz', mode: '100644' }],
    'text in a file': f => f.with(40, { path: f[40].path, mode: f[40].mode, content: 'echo hi' }),
    'a file renamed': f => f.with(40, { ...f[40], path: 'mine.sh' }),
    'a file turned into a link': f => f.with(40, { ...f[40], mode: '120000' }),
  };
  for (const [what, change] of Object.entries(cases)) {
    s.state = JSON.parse(kept);
    pushTo(repo(s), ref, change(filesOf(repo(s), ref)), s.clock.now());
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
    await assert.rejects((await open(s)).get('k'), { code: 'damaged' }, what);
  }
  // Put back by hand, it is the same record again, whatever commits lie in between.
  const files = filesOf(JSON.parse(kept).repos[0], ref);
  pushTo(repo(s), ref, files, s.clock.now());
  assert.equal(await db.get('k'), 'v');
});

test('a tree that GitHub cut short is damage, and nothing on that branch is deleted', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const fetch = async (url, o) => { const r = await s.fetch(url, o); if (o.method !== 'GET' || !/\/trees\//.test(url)) return r; return Response.json({ ...await r.json(), truncated: cut }); };
  let cut = false;
  const b = await open(s, { fetch });
  cut = true;
  await assert.rejects(b.get('k'), { code: 'damaged' });
  const before = branches(s);
  await assert.rejects(b.delete('k'), { code: 'github', message: /did not make/ });
  assert.deepEqual(branches(s), before);
});

test('a branch holding something the user added is never deleted', async () => {
  const s = newSim(), db = await open(s);
  await db.put('other', 1); await db.put('k', 'old');
  const [ref] = records(s).filter(r => !r.includes(records(s)[0].split('-')[1])), kept = JSON.stringify(s.state);
  const target = ref, branch = target.slice('refs/heads/'.length), key = (await db.list()).find(r => r.title === branch.slice(22, 46)).key;
  for (const file of [{ path: 'cake.md', mode: '100644', content: 'Who is bringing cake?' }, { path: 'empty.txt', mode: '100644' }]) {
    s.state = JSON.parse(kept);
    addFile(s, target, file);
    const mine = repo(s).refs[target], all = branches(s), refused = { code: 'github', message: new RegExp(`"${branch}".*"${file.path}"`) };
    await assert.rejects(db.get(key), { code: 'damaged' });
    await assert.rejects(db.delete(key), refused);
    await assert.rejects(db.forget(branch.slice(22, 46)), refused);
    await assert.rejects((await open(s)).erase(), refused);
    assert.deepEqual(branches(s), all, 'erase removes nothing at all if it has to refuse');
    // A save still works, keeps the branch, and says so.
    s.clock.advance(5000);
    assert.match((await db.put(key, 'new')).warning, refused.message);
    assert.equal(await db.get(key), 'new');
    assert.equal(repo(s).refs[target], mine);
    // Once the file is gone, the branch can go too.
    pushTo(repo(s), target, filesOf(repo(s), target).filter(f => f.path !== file.path), s.clock.now());
    await (await open(s)).erase();
    assert.deepEqual(branches(s), []);
  }
});

test('text written into one of the files is not thrown away either', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [ref] = records(s), files = filesOf(repo(s), ref);
  pushTo(repo(s), ref, files.with(3, { path: files[3].path, mode: files[3].mode, content: 'my only copy' }), s.clock.now());
  await assert.rejects(db.delete('k'), { code: 'github', message: new RegExp(files[3].path) });
  assert.deepEqual(records(s), [ref]);
});

test('a list in several pages is followed only on GitHub itself, and never misses a record', async () => {
  const s = newSim({ limits: { page: 2 } }), db = await open(s), names = ['a', 'b', 'c', 'd', 'e'];
  for (const n of names) { s.clock.advance(DAY); await db.put(n, n); }
  assert.deepEqual((await (await open(s)).list()).map(r => r.key).sort(), names);
  const asked = [], fetch = async (url, o) => {
    asked.push(String(url));
    const r = await s.fetch(url, o);
    return /matching-refs/.test(url) ? new Response(await r.text(), { headers: { Link: '<https://api.github.com.evil.test/steal?page=2>; rel="next"' } }) : r;
  };
  await assert.rejects(open(s, { fetch }), { code: 'github', message: /does not understand/ });
  assert.ok(asked.every(url => url.startsWith(`${API}/`)));
});

// Deleting a branch between two pages moves the rest up. The user's own branches start the same way, so they count too.
test('a branch deleted while the list is being read never hides another record', async () => {
  const names = Array.from({ length: 5 }, (_, i) => `k${i}`), s = newSim({ limits: { page: 2 } }), a = await open(s);
  for (const name of names) { s.clock.advance(DAY); await a.put(name, name); }
  for (const n of ['0-a', '0-b', '0-c']) repo(s).refs[`refs/heads/wwdb-${n}`] = repo(s).refs['refs/heads/main'];
  const kept = JSON.stringify(s.state), all = Object.keys(repo(s).refs).filter(r => r.startsWith('refs/heads/wwdb-') && !/cover/.test(r)).sort();
  for (const gone of all) for (const after of [1, 2, 3]) {
    s.state = JSON.parse(kept);
    let pages = 0, armed = false;
    const b = await open(s, { fetch: async (url, o) => { const r = await s.fetch(url, o); if (armed && /matching-refs/.test(url) && ++pages === after) delete repo(s).refs[gone]; return r; } });
    armed = true;
    const values = [];
    for (const name of names) values.push(await b.get(name));
    const missing = values.filter(v => v === undefined).length;
    assert.ok(missing <= (OURS.test(gone) ? 1 : 0), `${missing} missing after ${gone} went at page ${after}`);
  }
});

test("the user deleting branches of their own during two looks in a row doesn't hide a record either", async () => {
  const s = newSim({ limits: { page: 2 } }), a = await open(s), { refs } = repo(s), mine = ['0-a', '0-b', '0-c', '0-d'].map(n => `refs/heads/wwdb-${n}`);
  delete refs['refs/heads/wwdb-ideas'];
  for (const name of ['k0', 'k1', 'k2']) { s.clock.advance(DAY); await a.put(name, name); }
  for (const r of mine) refs[r] = refs['refs/heads/main'];
  // Three requests a look at first. The first of WWDB's branches moves up just before its page is read, both times.
  let pages = 0, armed = false;
  const b = await open(s, { fetch: async (url, o) => {
    const r = await s.fetch(url, o);
    if (armed && /matching-refs/.test(url)) { pages++; if (pages === 2) delete refs[mine[0]]; if (!/rel="next"/.test(r.headers.get('Link')) && refs[mine[1]]) { delete refs[mine[1]]; pages = 100; } if (pages === 101) delete refs[mine[2]]; }
    return r;
  } });
  armed = true;
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['k0', 'k1', 'k2']);
  assert.deepEqual(mine.map(r => r in refs), [false, false, false, true]);
});

test('new branches do not hold up a long list, and one that never holds still gives an error', async () => {
  const s = newSim({ limits: { page: 2 } }), a = await open(s);
  await a.put('k0', 'k0'); await a.put('k1', 'k1');
  const main = repo(s).refs['refs/heads/main'], busy = i => `refs/heads/wwdb-0-${String(i).padStart(4, '0')}`;
  let n = 0, drop = false;
  const b = await open(s, { fetch: (url, o) => {
    if (/matching-refs/.test(url)) { if (drop) delete repo(s).refs[busy(n)]; repo(s).refs[busy(++n)] = main; }
    return s.fetch(url, o);
  } });
  assert.equal(await b.get('k0'), 'k0');
  drop = true;
  const before = writes(s);
  await assert.rejects(b.put('k0', 'new'), { code: 'github', message: /kept changing/ });
  assert.equal(writes(s), before);
  assert.equal(await a.get('k0'), 'k0');
});

test('every way GitHub says "too fast" is waited out, and nothing is sent in between', async () => {
  const limited = async (answer, times, more) => {
    const s = newSim(), waits = [], sent = [];
    await (await open(s)).put('k', 'old');
    s.clock.advance(DAY);
    let left = times;
    const db = await open(s, { onWait: ms => waits.push(ms), ...more, fetch: (url, o) => {
      if (o.method === 'GET' || left-- <= 0) return s.fetch(url, o);
      sent.push(s.clock.now());
      return Promise.resolve(answer(s));
    } });
    const before = s.log.length, result = await db.put('k', 'new').then(() => 'saved', e => e);
    return { s, db, waits, sent, result, before, requests: s.log.length - before };
  };
  for (const status of [403, 429]) {
    for (const [answer, ms] of [[() => secondary(status), MINUTE], [() => secondary(status, { 'Retry-After': '20' }), 20 * SECOND], [s => primary(status, s.clock.now() + 3 * MINUTE), 3 * MINUTE], [s => primary(status, s.clock.now() - HOUR), MINUTE]]) {
      const { waits, result, s } = await limited(answer, 1);
      assert.equal(result, 'saved');
      assert.ok(waits.length === 1 && Math.abs(waits[0] - ms) <= SECOND, `${waits} instead of ${ms}`);
      assert.equal(await (await open(s)).get('k'), 'new');
    }
    // Still too fast after two waits: an error, the old value, and longer waits each time.
    const { result, sent, s } = await limited(() => secondary(status), Infinity);
    assert.equal(result.code, 'limit'); assert.match(result.message, /Nothing was saved/);
    assert.ok(sent[1] - sent[0] >= MINUTE && sent[2] - sent[1] >= 2 * MINUTE);
    assert.equal(await (await open(s)).get('k'), 'old');
  }
  // Most of an hour is not waited out. Nothing is sent until it is over.
  const { result, waits, db, s } = await limited(s => primary(403, s.clock.now() + 50 * MINUTE), 1);
  assert.equal(result.code, 'limit'); assert.match(result.message, /Try again in 50 minutes/); assert.deepEqual(waits, []);
  const before = s.log.length;
  await assert.rejects(db.get('k'), { code: 'limit', message: /minutes/ });
  assert.equal(s.log.length, before);
  s.clock.advance(50 * MINUTE + SECOND);
  assert.equal(await db.get('k'), 'old');
});

test('a wrong token, a missing permission and other refusals are told apart', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  await assert.rejects(open(s, { getToken: () => 'wrong' }), { code: 'auth', message: /login ended/ });
  await assert.rejects(open(s, { getToken: () => null }), { code: 'auth' });
  s.readOnly = true;
  await assert.rejects(db.put('k', 'new'), { code: 'auth', message: /Contents: read and write/ });
  s.readOnly = false;
  // The token stops covering the repository, or the repository is deleted. That must not look like an empty database.
  s.state.allowed = [];
  for (const run of [() => db.get('k'), () => db.list(), () => db.put('k', 1), () => db.erase(), () => make(s).startOver('passphrase')]) await assert.rejects(run(), { code: 'github', message: /does not show/ });
  s.state.allowed = [repo(s).id];
  assert.equal(await db.get('k'), 'old');
  // A 403 for any other reason is not taken for a rate limit.
  const waits = [], rule = await open(s, { onWait: ms => waits.push(ms), fetch: (url, o) => o.method === 'GET' ? s.fetch(url, o) : Promise.resolve(Response.json({ message: 'Blocked by a rule' }, { status: 403 })) });
  await assert.rejects(rule.put('k', 'new'), { code: 'github', message: /Nothing was saved.*Blocked by a rule/ });
  assert.deepEqual(waits, []);
});

test('WWDB stops at its own number of saves a day', async () => {
  const s = newSim(), db = await open(s); // setting up was the first
  for (let i = 1; i < LIMITS.savesPerDay; i++) await db.put('k', i);
  const before = writes(s);
  await assert.rejects(db.put('k', 'more'), { code: 'limit', message: /60 saves a day/ });
  assert.equal(writes(s), before);
  s.clock.advance(DAY);
  await db.put('k', 'more');
  assert.equal(await db.get('k'), 'more');
});

test('a connection dropped at any request leaves the old value or the new one, and says which is possible', async () => {
  for (const trouble of ['drop', 'drop after', 500]) for (let at = 0; at < MOST; at++) {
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
    assert.deepEqual([branches(s).length, records(s).length], [2, 1], what);
    if (at >= requests) { assert.ok(at > 15); break; }
  }
});

test('the login ending at any point of a save changes nothing or finishes it', async () => {
  for (let after = 0; after < 8; after++) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(5000);
    let left = after, on = false;
    const ending = await open(s, { fetch: (url, o) => { if (on && o.method !== 'GET' && left-- <= 0) s.revoked = true; return s.fetch(url, o); } });
    on = true;
    const result = await ending.put('k', 'new').then(r => r, e => e);
    s.revoked = false;
    const now = await db.get('k');
    if (!(result instanceof Error)) assert.equal(now, 'new'); else { assert.equal(result.code, 'auth', result.stack); assert.equal(now, after < 5 ? 'old' : 'new', `after ${after}`); }
  }
});

test('two windows never lose a save without saying so', async () => {
  const s = newSim(), a = await open(s), b = await open(s);
  await a.put('k', 'start');
  s.clock.advance(5000);
  // Window b saves the same record in the middle of a's save, at each of its requests in turn.
  let at = 0;
  for (; at < MOST; at++) {
    let n = 0, other = null, on = false;
    s.clock.advance(DAY);
    const slow = await open(s, { fetch: async (url, o) => { if (on && n++ === at) { on = false; other = await b.put('k', `b${at}`).then(() => 'saved', e => e.code); } return s.fetch(url, o); } });
    on = true;
    const mine = await slow.put('k', `a${at}`).then(() => 'saved', e => e.code);
    if (other === null) break;
    s.clock.advance(5000);
    const now = await a.get('k');
    assert.ok([mine, other].includes('saved'), `${at}: ${mine}, ${other}`);
    assert.ok([mine === 'saved' && `a${at}`, other === 'saved' && `b${at}`].includes(now), `${at}: ${mine}, ${other}, ${now}`);
    if (other === 'saved' && mine !== 'saved') { assert.equal(mine, 'conflict'); assert.equal(now, `b${at}`); }
    assert.equal(records(s).length, 1);
  }
  assert.ok(at > 15 && at < MOST, 'every request had its turn');
});

test('a database erased in the middle of a save leaves nothing behind, and the save does not claim to have worked', async () => {
  let at = 0;
  for (let fired = true; fired && at < MOST; at++) {
    const s = newSim(), a = await open(s), b = await open(s);
    await a.put('k', 'old');
    s.clock.advance(5000);
    let n = 0, on = false, confirmed = false, seen = false;
    fired = false;
    const slow = await open(s, { fetch: async (url, o) => {
      if (on && n++ === at) { on = false; fired = true; confirmed = seen; await b.erase(); }
      const r = await s.fetch(url, o);
      // From here on the save is confirmed, and only the old copy is still being removed.
      if (on && /matching-refs/.test(url) && records(s).length === 2 && !named(s, /-writing_/).length) seen = true;
      return r;
    } });
    on = true;
    const result = await slow.put('k', 'new').then(r => r, e => e);
    if (!fired) break;
    if (result instanceof Error) assert.ok(['conflict', 'missing'].includes(result.code), `request ${at}: ${result.stack}`); else assert.ok(confirmed, `request ${at}`);
    const left = branches(s);
    assert.ok(left.every(r => /-writing_/.test(r)), `request ${at} left ${left}`);
  }
  assert.ok(at > 15 && at < MOST);
});

// The commit is still there after its branch was deleted, so the final name could be made regardless.
test('a save whose branch another window removed is not finished', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  let looks = 0, on = false;
  const slow = await open(s, { fetch: async (url, o) => {
    if (on && /matching-refs/.test(url) && named(s, /-writing_/).length) for (const r of named(s, /-writing_/)) { looks++; delete repo(s).refs[r]; }
    return s.fetch(url, o);
  } });
  on = true;
  s.clock.advance(5000);
  await assert.rejects(slow.put('k', 'new'), { code: 'missing', message: /Nothing was saved/ });
  assert.equal(looks, 1);
  assert.equal(await db.get('k'), 'old'); assert.equal(branches(s).length, 2);
});

test('two windows setting up at once end up with one database', async () => {
  const s = newSim(), results = await Promise.allSettled([make(s), make(s), make(s)].map(async (db, i) => { await db.connect('passphrase'); await db.put(`k${i}`, i); return db; }));
  assert.ok(results.every(r => r.status === 'fulfilled' || r.reason.code === 'conflict'), JSON.stringify(results));
  assert.ok(named(s, /cover/).length <= 1);
  const db = await open(s).catch(e => { assert.equal(e.code, 'conflict'); s.clock.advance(HOUR); return open(s); });
  for (const [i, r] of results.entries()) if (r.status === 'fulfilled') assert.equal(await db.get(`k${i}`), i);
});

test('a list that is slow to show a save gives the right value or an error', async () => {
  for (const lag of [1000, 20_000, 50_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(MINUTE);
    const seen = [{ at: 0, refs: { ...repo(s).refs } }];
    // Each list shows the branches as they were `lag` milliseconds earlier.
    const slow = await open(s, { fetch: async (url, o) => {
      const real = repo(s).refs;
      if (/matching-refs/.test(url)) repo(s).refs = { ...seen.findLast(x => x.at <= s.clock.now() - lag).refs };
      try { return await s.fetch(url, o); }
      finally { repo(s).refs = real; seen.push({ at: s.clock.now(), refs: { ...real } }); }
    } });
    const result = await slow.put('k', 'new').then(() => 'saved', e => e.message);
    if (lag < 30_000) assert.equal(result, 'saved'); else assert.match(result, /does not show the save yet/);
    s.clock.advance(MINUTE);
    assert.equal(await (await open(s)).get('k'), 'new', String(lag));
  }
});

test('a save taken back while the list lags is really gone', async () => {
  const s = newSim(), a = await open(s), b = await open(s);
  await a.put('k', 'start');
  s.clock.advance(5000);
  // b saves just before a's save counts. a's list then shows b's save, but not a's own yet.
  let hide = null;
  const slow = await open(s, { fetch: async (url, o) => {
    if (!hide && o.method === 'POST' && /git\/refs$/.test(url) && !/-writing_/.test(o.body)) { hide = JSON.parse(o.body).ref; await b.put('k', 'b'); }
    const r = await s.fetch(url, o);
    return hide && /matching-refs/.test(url) ? Response.json((await r.json()).filter(x => x.ref !== hide)) : r;
  } });
  const result = await slow.put('k', 'a').then(() => 'saved', e => e);
  s.clock.advance(5000);
  const now = await a.get('k');
  if (/Nothing was saved/.test(result.message)) { assert.equal(now, 'b'); assert.ok(!repo(s).refs[hide]); }
  else assert.fail(`${result.message ?? result}, and the value is ${now}`);
});

test('temporary names that could not be deleted go with the next save, whichever window makes it', async () => {
  const s = newSim();
  const stuck = await open(s, { fetch: (url, o) => o.method === 'DELETE' && /-writing_/.test(url) ? Promise.resolve(Response.json({ message: 'No' }, { status: 500 })) : s.fetch(url, o) });
  await stuck.put('a', 1);
  assert.deepEqual([named(s, /-writing_/).length, records(s).length], [2, 1], 'the cover and the record have two names');
  const b = await open(s);
  assert.equal(await b.get('a'), 1);
  assert.deepEqual((await b.list()).map(r => r.key), ['a']);
  await b.put('b', 2);
  assert.deepEqual([named(s, /-writing_/).length, branches(s).length], [0, 3]);
});

test('a copied branch is noticed, and a restored old version never wins', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  const [old] = records(s), sha = repo(s).refs[old];
  s.clock.advance(5000);
  await db.put('k', 'new');
  repo(s).refs[old] = sha;
  assert.equal(await db.get('k'), 'new');
  await db.put('k', 'newer');
  assert.deepEqual([records(s).length, await db.get('k')], [1, 'newer']);
  const [now] = records(s);
  repo(s).refs[now.replace(/wwdb-[0-9a-f]{16}/, `wwdb-${'c'.repeat(16)}`)] = repo(s).refs[now];
  await assert.rejects(db.get('k'), { code: 'conflict', message: /exists twice/ });
  // Renamed to pass for another save, it does not open.
  for (const r of records(s)) delete repo(s).refs[r];
  repo(s).refs[now.replace(/-(\d+)-([0-9a-f]{8}-\d+)$/, (_, n, rest) => `-${Number(n) + 1}-${rest}`)] = sha;
  await assert.rejects(db.get('k'), { code: 'damaged' });
});

test('a branch the user made the default cannot be deleted, and WWDB says so', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  [repo(s).default_branch] = records(s).map(r => r.slice('refs/heads/'.length));
  await assert.rejects(db.delete('k'), { code: 'github', message: /default branch/ });
  assert.equal(await db.get('k'), 'v');
});

test('erasing says where to delete what GitHub keeps', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  assert.deepEqual(await db.erase(), [`https://github.com/${REPO}/settings`]);
  assert.deepEqual(branches(s), []);
});

test('starting over removes a database that cannot be opened, and only that', async () => {
  const s = newSim(), mine = ownStuff(s), db = await open(s);
  await db.put('k', 'v');
  await assert.rejects(make(s).startOver('passphrase'), { code: 'conflict' });
  delete repo(s).refs[named(s, /cover/)[0]];
  await assert.rejects(make(s).connect('passphrase'), e => e.code === 'damaged' && e.startOver);
  const again = make(s);
  await again.startOver('passphrase');
  assert.deepEqual(await again.list(), []);
  assert.deepEqual(ownStuff(s), mine);
  assert.equal(branches(s).length, 1);
});
