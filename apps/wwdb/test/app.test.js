import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PLATFORMS, platform } from '../platforms.js';
import { addRead, addSave, lasted, rank, track, duration, timeForGb, CEILINGS, GB } from '../leaderboard.js';
import { fastClock, openPractice, troubleFor, waitText } from '../practice.js';
import { answers, loginSteps, makeAuth, stateOf } from '../login.js';
import { FORMATS, SAMPLES } from '../try-it.js';
import { Raid } from '../../../src/raid.js';
import { createWorld } from '../../../sim/world.js';

test('every platform has what the page needs', async () => {
  assert.deepEqual(PLATFORMS.map(p => p.id).sort(), ['calendar', 'drive', 'forms', 'github', 'habitica', 'lichess', 'ogs', 'sheets', 'slides', 'todoist', 'trello', 'visualizer', 'youtube']);
  for (const p of PLATFORMS) {
    for (const field of ['name', 'format', 'disguise', 'where', 'group']) assert.equal(typeof p[field], 'string', `${p.id}.${field}`);
    assert.equal(p.piece.length, 2);
    assert.ok(FORMATS[p.format], `${p.id} has a drawing`);
    if (p.group === 'google') assert.match(p.scope(), /^https:\/\/www\.googleapis\.com\/auth\//);
    const { Backend, limits } = await p.load();
    for (const limit of ['recordBytes', 'dailyBytes']) assert.ok(limits[limit] > 0, `${p.id} ${limit}`);
    for (const method of ['connect', 'put', 'get', 'list', 'delete', 'forget', 'erase', 'startOver', 'lock']) assert.equal(typeof Backend.prototype[method], 'function', `${p.id}.${method}()`);
  }
  assert.match(platform('youtube').unavailable, /^Paused/, 'real YouTube is paused, see docs/ROADMAP.md');
  assert.ok(platform('youtube').legal.terms && platform('youtube').legal.revoke);
});

test('piece counts come from what each connector returns', () => {
  const count = (id, result) => platform(id).pieces(result);
  assert.equal(count('lichess', { games: [['e4', 'c5'], ['d4']] }), 3);
  assert.equal(count('trello', { decks: [Array(52).fill(0), Array(52).fill(0)] }), 104);
  assert.equal(count('sheets', { pixels: { cells: [[0, 0, 0]], columns: 1 } }), 1);
  assert.equal(count('calendar', { starts: ['a', 'b'] }), 2);
  assert.equal(count('ogs', { moves: ['Bpd', 'Wdp'] }), 2);
  assert.equal(count('visualizer', { shot: { elapsed: [0, 0.25] } }), 2);
  assert.equal(count('forms', { quiz: [{}, {}] }), 2);
  assert.equal(count('slides', { slides: [[{}, {}], [{}]] }), 3);
  assert.equal(count('drive', { folders: [{}] }), 1);
  assert.equal(count('todoist', { chores: [{}, {}] }), 2);
  assert.equal(count('habitica', { rewards: [{}] }), 1);
  assert.equal(count('github', { files: [{}, {}] }), 2);
  assert.equal(count('youtube', { videos: [{ id: 'a' }] }), 1);
});

test('the leaderboard adds up saves and puts the slowest first', () => {
  const quick = addSave(addSave(undefined, { bytes: 10, ms: 100, requests: 2, pieces: 4 }), { bytes: 30, ms: 300, requests: 6, pieces: 12 });
  const slow = addSave(undefined, { bytes: 10, ms: 5000, requests: 20, pieces: 10 });
  const rows = rank({ sheets: quick, trello: slow, lichess: { saves: 0, bytes: 0, ms: 0, requests: 0, pieces: 0 } });
  assert.deepEqual(rows.map(r => r.id), ['trello', 'sheets']);
  assert.deepEqual(rows[1], { id: 'sheets', saves: 2, bytes: 40, msPerByte: 10, requestsPerByte: 0.2, piecesPerByte: 0.4, gbMs: 10 * GB, readMsPerByte: null, after30: null, after90: null });
  assert.equal(rank({ sheets: addRead(quick, { bytes: 10, ms: 50 }) })[0].readMsPerByte, 5);
  assert.equal(addSave(addRead(undefined, { bytes: 1, ms: 2 }), { bytes: 1, ms: 1, requests: 1, pieces: 1 }).readMs, 2, 'a save keeps the read totals');
});

test('the ceilings match the spec', () => {
  assert.deepEqual(CEILINGS.map(c => duration(timeForGb(c.bytesPerDay))), ['13,700 years', '9.5 years', '29 days']);
  assert.equal(duration(1000), '1 second');
  assert.equal(duration(12.34), '12 ms');
});

test('practice waits are 12 times shorter, but the clock counts them in full', async () => {
  let real = 1000, slept = 0;
  const clock = fastClock({ real: () => real, sleep: async ms => { slept += ms; real += ms; } });
  await clock.sleep(60_000);
  assert.equal(slept, 5000);
  assert.equal(clock.now(), 61_000);
  clock.skip(86_400_000);
  assert.equal(clock.now(), 86_461_000);
  assert.match(waitText('Trello', 60_000, true), /Waiting 1 minute\. .*shortened.*5 seconds/);
  assert.doesNotMatch(waitText('Trello', 60_000, false), /shortened/);
});

test('trouble switches', () => {
  assert.equal(troubleFor('trello', {}), null);
  assert.deepEqual(troubleFor('trello', { drops: true, down: 'trello' }, 1), { seed: 1, rate: 1, kinds: [503] });
  assert.deepEqual(new Set(troubleFor('sheets', { slow: true, down: 'trello' }, 1).kinds), new Set([429]));
  assert.ok(troubleFor('sheets', { drops: true, slow: true }, 1).rate <= 0.5);
});

test('practice mode refuses real addresses', async () => {
  const practice = await openPractice();
  for (const p of PLATFORMS) await assert.rejects(practice.fetch(p.id)('https://example.com/'), /blocked/);
  await assert.rejects(practice.fetch('trello')('https://lichess.org/api/account'), /blocked/);
});

test('logins: Google platforms share one, and another tab’s answer is ignored', () => {
  assert.deepEqual(loginSteps(PLATFORMS).map(s => [s.name, s.platforms.length]), [['Lichess', 1], ['Trello', 1], ['Google', 6], ['Online-Go', 1], ['Visualizer', 1], ['Habitica', 1], ['Todoist', 1], ['GitHub', 1]]);
  assert.equal(stateOf('https://lichess.org/oauth?state=abc'), 'abc');
  const back = encodeURIComponent('http://localhost:5175/callback.html?state=xyz');
  assert.equal(stateOf(`https://trello.com/1/authorize?return_url=${back}`), 'xyz');
  assert.ok(answers('abc', { search: '?code=1&state=abc' }));
  assert.ok(!answers('abc', { search: '?code=1&state=other' }));
  assert.ok(!answers('xyz', { search: '?state=other', hash: '#token=t' }));
});

test('the Try it panel reads every sample back in every format', () => {
  for (const text of [...SAMPLES, '', '😀é'.repeat(20)]) {
    const bytes = new TextEncoder().encode(text);
    for (const [name, f] of Object.entries(FORMATS)) assert.deepEqual([...f.decode(f.encode(bytes))], [...bytes], `${name}: ${text}`);
  }
});

test('the leaderboard counts how many records last 30 and 90 days', () => {
  const day = 86_400_000, row = (title, more) => ({ title, key: title, value: 1, ...more });
  let kept = track(undefined, [row('a'), row('b'), row('c')], 0);
  assert.equal(lasted(kept, 30), null);
  kept = track(kept, [row('a'), row('b', { key: undefined, error: 'broken' })], 30 * day); // c is gone
  assert.deepEqual(lasted(kept, 30), { of: 3, ok: 1 }); assert.equal(lasted(kept, 90), null);
  kept = track(kept, [row('a'), row('b'), row('c')], 40 * day, 'b'); // b was saved again, so it is new
  assert.deepEqual(lasted(kept, 30), { of: 2, ok: 2 });
  assert.deepEqual(lasted(track(kept, [row('a')], 100 * day), 90), { of: 2, ok: 1 });
});

test('RAID letters are fixed, because saved pieces hold them', () => {
  assert.deepEqual(Object.fromEntries(PLATFORMS.map(p => [p.id, p.code])), { lichess: 'l', trello: 't', sheets: 's', forms: 'f', calendar: 'c', youtube: 'y', ogs: 'o', visualizer: 'v', slides: 'p', drive: 'd', todoist: 'k', habitica: 'h', github: 'g' });
});

test('RAID works across the real connectors and their simulators', async () => {
  const world = createWorld({ clock: fastClock({ sleep: async () => {} }) }), open = {}, out = new Set();
  for (const id of ['sheets', 'forms', 'visualizer', 'ogs', 'slides', 'drive', 'todoist', 'habitica', 'github']) {
    const p = platform(id), { Backend, limits } = await p.load(), sim = world.sims[id];
    const db = new Backend({ getToken: () => p.practiceToken?.(sim.token) ?? sim.token, fetch: sim.fetch, wait: world.clock.sleep, now: world.clock.now, ...p.options });
    await db.connect('a practice phrase');
    open[p.code] = { code: p.code, name: p.name, limits, db };
  }
  const raid = new Raid({ now: world.clock.now, platforms: () => Object.values(open).map(p => out.has(p.code) ? { ...p, db: null } : p) });
  await raid.put('cus_002', 'Leo Park, free plan, $0', { mode: 'parity', on: ['s', 'f', 'v'] });
  await raid.put('cus_003', 'Mina', { mode: 'mirror', on: ['o', 's'] });
  await raid.put('cus_004', 'Tom', { mode: 'parity', on: ['p', 'd', 'k'] });
  await raid.put('cus_005', 'Asha', { mode: 'mirror', on: ['h', 'g'] });
  for (const gone of 'sfv') { out.clear(); out.add(gone); assert.equal((await raid.get('cus_002')).value, 'Leo Park, free plan, $0'); }
  out.clear(); out.add('s');
  assert.equal((await raid.get('cus_003')).value, 'Mina');
  for (const gone of 'pdk') { out.clear(); out.add(gone); assert.equal((await raid.get('cus_004')).value, 'Tom'); }
  for (const gone of 'hg') { out.clear(); out.add(gone); assert.equal((await raid.get('cus_005')).value, 'Asha'); }
});

test('the Online-Go login asks for the app’s own ID and comes back to this page', async t => {
  assert.equal(platform('ogs').unavailable, undefined); assert.ok(platform('ogs').caution);
  const kept = new Map();
  Object.assign(globalThis, { location: { origin: 'http://localhost:5175' }, sessionStorage: { setItem: (k, v) => kept.set(k, v), getItem: k => kept.get(k) ?? null, removeItem: k => kept.delete(k) } });
  t.after(() => { delete globalThis.location; delete globalThis.sessionStorage; });
  const [step] = loginSteps([platform('ogs')]), address = new URL(await (await makeAuth(step, { ogsId: 'my-app' })).begin());
  assert.equal(address.origin, 'https://online-go.com'); assert.equal(address.searchParams.get('client_id'), 'my-app');
  assert.equal(address.searchParams.get('redirect_uri'), 'http://localhost:5175/callback.html'); assert.equal(stateOf(address.href), address.searchParams.get('state'));
  assert.equal(address.searchParams.get('code_challenge_method'), 'S256');
});

test('pasted tokens stay in memory, and WWDB says it can’t end them', async () => {
  const [todoist, github] = loginSteps([platform('todoist'), platform('github')]), ids = { todoistToken: 'abc', githubRepo: 'me/data', githubToken: 'def' };
  const a = await makeAuth(todoist, ids), b = await makeAuth(github, ids);
  assert.deepEqual([a.token(), b.token(), a.options, b.options], ['abc', 'def', {}, { repo: 'me/data' }]);
  assert.ok(!JSON.stringify([a, b]).match(/abc|def/), 'a token must not end up in anything that is saved');
  assert.equal(await a.signOut(), false); assert.equal(a.token(), null);
  for (const p of PLATFORMS.filter(p => p.pasted)) assert.match(p.revoke, /^https:/);
  const [{ Backend }] = [await platform('github').load()];
  assert.ok(new Backend({ getToken: b.token, ...b.options }));
  await assert.rejects(makeAuth({ group: 'habitica', name: 'Habitica' }, ids), /no login/);
});

test('the page may contact every platform that real accounts are on for, and no other', async () => {
  const code = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const hosts = { lichess: 'lichess.org', trello: 'api.trello.com', sheets: 'sheets.googleapis.com', forms: 'forms.googleapis.com', slides: 'slides.googleapis.com', drive: 'www.googleapis.com/drive', calendar: 'www.googleapis.com/calendar', youtube: 'www.googleapis.com/youtube', ogs: 'online-go.com', visualizer: 'visualizer.coffee', todoist: 'api.todoist.com', habitica: 'habitica.com', github: 'api.github.com' };
  for (const p of PLATFORMS) assert.equal(code.includes(`'https://${hosts[p.id]}/`), !p.unavailable, p.id);
});
