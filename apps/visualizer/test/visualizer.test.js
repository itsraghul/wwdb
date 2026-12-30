// Runs against a simulator written from Visualizer's documentation and source, never the real Visualizer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VisualizerBackend, LIMITS } from '../src/visualizer-backend.js';
import { visualizerSim } from '../../../sim/visualizer.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';
import { inMemory } from '../../../src/usage.js';
import { encode, decode } from '../../../src/codecs/espresso.js';

const MINUTE = 60_000, DAY = 86_400_000;
const newSim = options => visualizerSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new VisualizerBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const isMine = (s, x) => x.user === s.state.me.id;
const ours = s => s.state.shots.filter(x => isMine(s, x) && /^WWDB /.test(x.title));
const records = s => ours(s).filter(x => /^WWDB [0-9a-f]{24}-/.test(x.title));
const covers = s => ours(s).filter(x => /^WWDB cover /.test(x.title));
const ownStuff = s => structuredClone(s.state.shots.filter(x => !(isMine(s, x) && /^WWDB /.test(x.title))));
const uploads = s => s.log.filter(r => r.method === 'POST' && r.status === 200).length;
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const day = s => new Date(s.clock.now()).toISOString().slice(0, 10);
// Runs `act` once, just before the first request that matches.
const before = (s, matches, act) => {
  let done = false;
  return async (url, options = {}) => {
    if (!done && matches(options.method ?? 'GET', String(url))) { done = true; await act(); }
    return s.fetch(url, options);
  };
};
const rewrite = (s, matches, change) => async (url, options = {}) => {
  const r = await s.fetch(url, options);
  if (!r.ok || !matches(options.method ?? 'GET', String(url))) return r;
  const data = await r.json();
  return Response.json(change(data) ?? data);
};
const isList = (method, url) => method === 'GET' && url.includes('/shots?');

contract('Visualizer', { sim: newSim, make, big: 150, ownStuff });

// ---------- the format ----------

test('espresso round trips, also through JSON, and stays within a real machine’s range', () => {
  for (const size of [0, 1, 2, 3, 20, 129, 229, 1000]) for (const fill of [0, 255, null]) {
    const b = fill === null ? crypto.getRandomValues(new Uint8Array(size)) : new Uint8Array(size).fill(fill), shot = JSON.parse(JSON.stringify(encode(b)));
    assert.deepEqual(decode(shot), b, `${size} bytes`);
    assert.ok(shot.pressure.every(p => p >= 6 && p <= 8.55) && shot.flow.every(f => f >= 1 && f <= 3.55));
    assert.ok(shot.elapsed.every((t, i) => t === i / 4));
  }
  const all = Uint8Array.from({ length: 512 }, (_, i) => (i % 2 ? i >> 1 : 255 - (i >> 1))); // every byte in both curves
  assert.deepEqual(decode(JSON.parse(JSON.stringify(encode(all)))), all);
});

test('espresso output is unchanged, so saved shots stay readable', () => {
  assert.deepEqual(encode(new TextEncoder().encode('Asha')), { elapsed: [0, 0.25, 0.5, 0.75], pressure: [6, 6.65, 7.04, 8.24], flow: [1.04, 2.15, 1.97, 1.98] });
});

test('a full record is a shot of 29 seconds', () => {
  assert.equal(encode(new Uint8Array(LIMITS.recordBytes + 29)).elapsed.at(-1), 29);
  assert.deepEqual([encode(new Uint8Array(129)).elapsed.length, encode(new Uint8Array(129)).elapsed.at(-1)], [67, 16.5]); // 100 bytes
});

test('espresso refuses every shot that is not exactly as it was made', () => {
  const bytes = new TextEncoder().encode('Asha Raman'), hurt = change => { const s = structuredClone(encode(bytes)); change(s); return () => decode(s); };
  const all = (s, act) => [s.elapsed, s.pressure, s.flow].forEach(act);
  const cases = {
    'a sample missing in the middle': s => all(s, c => c.splice(2, 1)),
    'a sample missing, with the times closed up': s => { all(s, c => c.splice(2, 1)); s.elapsed = s.elapsed.map((_, i) => i / 4); },
    'the last sample missing': s => all(s, c => c.pop()),
    'the first sample missing': s => { all(s, c => c.shift()); s.elapsed = s.elapsed.map((_, i) => i / 4); },
    'one sample more': s => { s.elapsed.push(s.elapsed.length / 4); s.pressure.push(7); s.flow.push(2); },
    'two samples swapped': s => { for (const c of [s.pressure, s.flow]) [c[1], c[2]] = [c[2], c[1]]; },
    'rows out of order': s => all(s, c => c.reverse()),
    'another pace': s => { s.elapsed = s.elapsed.map(t => t * 2); },
    'one curve shorter': s => s.flow.pop(),
    'one curve longer': s => s.pressure.push(6),
    'no flow': s => { delete s.flow; },
    'no samples': s => all(s, c => { c.length = 0; }),
    'one step up': s => { s.pressure[3] = Math.round(s.pressure[3] * 100 + 1) / 100; },
    'off the grid': s => { s.pressure[3] += 0.004; },
    'a hair off': s => { s.flow[3] += 1e-12; },
    'too high': s => { s.pressure[3] = 8.56; },
    'too low': s => { s.flow[3] = 0.99; },
    'text': s => { s.pressure[3] = String(s.pressure[3]); },
    'times as text': s => { s.elapsed = s.elapsed.map(String); },
    'a gap': s => { s.flow[3] = null; },
    'not a number': s => { s.flow[3] = NaN; },
    'rounded to one decimal': s => { s.pressure = s.pressure.map(p => Math.round(p * 10) / 10); },
  };
  for (const [what, change] of Object.entries(cases)) assert.throws(hurt(change), Error, what);
  assert.throws(() => decode({}));
  // Any single step, anywhere, is noticed.
  const clean = encode(bytes);
  for (const c of ['pressure', 'flow']) for (let i = 0; i < clean[c].length; i++) for (const by of [-1, 1]) assert.throws(hurt(s => { s[c][i] = Math.round(s[c][i] * 100 + by) / 100; }), Error, `${c} ${i} ${by}`);
});

test('a wrong length is refused even when the checksum is right', () => {
  const forged = body => { // the format written out again, so that the test can lie about the length
    let crc = 0xffff;
    for (const b of body) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff; }
    const all = [...body, crc >> 8, crc & 255], every = first => all.filter((_, i) => i % 2 === first);
    return { elapsed: every(0).map((_, i) => i / 4), pressure: every(0).map(b => (600 + b) / 100), flow: every(1).map(b => (100 + b) / 100) };
  };
  assert.deepEqual(decode(forged([0, 3, 7, 8, 9, 0])), Uint8Array.of(7, 8, 9));
  for (const body of [[0, 1, 7, 8, 9, 0], [0, 5, 7, 8, 9, 0], [1, 3, 7, 8, 9, 0], [0, 3, 7, 8, 9, 1]]) assert.throws(() => decode(forged(body)), /wrong length/, body.join());
});

// ---------- what a save leaves behind ----------

test('a save is one private shot whose name and decoration say nothing about the data', async () => {
  const s = newSim(), db = await open(s), { url, shot } = await db.put('k', 'hello');
  const [saved] = records(s);
  assert.equal(url, `https://visualizer.coffee/shots/${saved.id}`);
  assert.deepEqual([saved.timeframe, saved.data.espresso_pressure, saved.data.espresso_flow], [shot.elapsed, shot.pressure, shot.flow]);
  assert.deepEqual(Object.keys(saved.data).sort(), ['espresso_flow', 'espresso_pressure', 'espresso_temperature_mix']);
  assert.ok(saved.data.espresso_temperature_mix.every(t => t >= 92 && t <= 94));
  assert.match(saved.title, /^WWDB [0-9a-f]{24}-\d+-[0-9a-f]{8}-\d+$/);
  assert.equal(Math.abs(saved.start - s.clock.now()) < 10 * MINUTE, true);
  // The temperature is decoration, so losing it loses nothing.
  delete saved.data.espresso_temperature_mix;
  assert.equal(await db.get('k'), 'hello');
});

test('the same value saved twice never becomes one shot, and only the newest is left', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v'); await db.put('k', 'v'); await db.put('j', 'v');
  assert.equal(records(s).length, 2); assert.equal(uploads(s), 4);
  assert.deepEqual((await db.list()).map(r => r.key).sort(), ['j', 'k']);
});

// ---------- the user's own things ----------

test('the user’s own shots, similar names and strangers’ shots are never touched', async () => {
  const s = newSim(), me = s.state.me.id, old = Math.floor((s.clock.now() - 3 * DAY) / 1000).toString(36);
  const names = [`my WWDB writing 00000003 ${old}`, 'WWDB', 'wwdb cover 00000000', 'WWDB cover 0000000', 'WWDB espresso, very bad'];
  names.forEach((title, i) => s.state.shots.push({ ...s.state.shots[0], id: `own${i}`, user: me, title, created: s.clock.now(), sha: `own${i}` }));
  const others = () => structuredClone(s.state.shots.filter(x => !/^WWDB (cover [0-9a-f]{8}|writing|[0-9a-f]{24}-)/.test(x.title) || x.user !== me)), mine = others();
  const db = await open(s);
  await db.put('a', 1); await db.put('b', 2); await db.delete('a');
  assert.deepEqual(await db.erase(), []);
  assert.deepEqual(others(), mine); assert.equal(s.state.shots.length, mine.length);
});

test('nothing is saved while the profile is public, but records can still be read and deleted', async () => {
  const s = newSim();
  s.state.me.public = true;
  await assert.rejects(open(s), { code: 'visualizer', message: /profile is public/ });
  assert.equal(writes(s), 0);
  s.state.me.public = false;
  const db = await open(s);
  await db.put('k', 'v');
  s.state.me.public = true; // switched while WWDB is open
  const before = writes(s);
  await assert.rejects(db.put('k', 'w'), { code: 'visualizer', message: /profile is public/ });
  assert.equal(writes(s), before); assert.equal(await db.get('k'), 'v');
  assert.equal(await db.delete('k'), true);
});

// ---------- the token ----------

test('a dead token is an ended login, never a missing or damaged record', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  s.revoked = true;
  for (const act of [() => db.get('k'), () => db.list(), () => db.put('k', 'w'), () => db.delete('k'), () => db.erase(), () => open(s)]) await assert.rejects(act(), { code: 'auth' });
  s.revoked = false;
  assert.equal(await db.get('k'), 'v');
  // It dies between the list and the shot, so the shot arrives without its curves.
  let on = false, lost = false;
  const dying = await open(s, { fetch: before(s, (m, u) => on && m === 'GET' && /shots\/[0-9a-f-]{36}$/.test(u), () => { s.revoked = true; }) });
  on = true;
  await assert.rejects(dying.get('k'), { code: 'auth' });
  s.revoked = false;
  // Even if the list came back as a stranger's, as it does without a search.
  const stranger = await open(s, { fetch: rewrite(s, (m, u) => lost && isList(m, u), () => ({ data: [], paging: { count: null, page: 1, limit: 10, pages: null }, user_id: null })) });
  lost = true;
  await assert.rejects(stranger.get('k'), { code: 'auth' });
});

test('a token without every permission is refused before anything is uploaded', async () => {
  for (const scopes of [['read'], ['write'], ['read', 'upload'], ['upload']]) {
    const s = newSim();
    s.scopes = scopes;
    await assert.rejects(open(s), { code: 'auth', message: /permission/ }, scopes.join());
    assert.equal(uploads(s), 0, scopes.join()); assert.equal(ours(s).length, 0);
  }
});

test('a token for another account stops everything', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  s.state.me.id = 'someone-else';
  await assert.rejects(db.get('k'), { code: 'auth', message: /another account/ });
});

test('the token is only ever sent in the header', async () => {
  const s = newSim(), seen = [];
  const db = await open(s, { fetch: (url, o = {}) => { seen.push(`${url} ${o.body ?? ''}`); assert.equal(o.headers.Authorization, `Bearer ${s.token}`); return s.fetch(url, o); } });
  await db.put('k', 'v');
  assert.ok(!seen.join().includes(s.token)); assert.ok(!JSON.stringify(db.usage.get()).includes(s.token));
});

// ---------- limits ----------

test('WWDB stops at four shots a day, counting the cover, before anything is written', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage });
  for (let i = 0; i < 3; i++) await db.put('k', i);
  assert.deepEqual(usage.get().made, { day: day(s), shots: 4 }); assert.equal(uploads(s), 4);
  assert.ok(usage.get().bytes > 0, 'the byte count is undisturbed');
  const before = writes(s);
  await assert.rejects(db.put('k', 9), { code: 'limit', message: /at most 4 shots a day/ });
  assert.equal(writes(s), before); assert.equal(await db.get('k'), 2);
  s.clock.advance(DAY);
  await db.put('k', 9);
  assert.equal(await db.get('k'), 9);
});

test('two full days either side of midnight stay within Visualizer’s own limit', async () => {
  const s = newSim(), db = await open(s);
  s.clock.advance(DAY / 2 - (s.clock.now() - Date.UTC(2026, 11, 29, 12)) - 60 * MINUTE); // 23:00
  for (let i = 0; i < 3; i++) await db.put('k', i);
  assert.equal(day(s), '2026-12-29');
  s.clock.advance(70 * MINUTE);
  for (let i = 0; i < 4; i++) await db.put('k', `next ${i}`);
  assert.equal(s.log.filter(r => r.status === 422).length, 0); assert.equal(uploads(s), 8);
});

test('when the user’s own shots used up the day, the save says so and changes nothing', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  s.state.uploads = Array(10).fill(s.clock.now());
  await assert.rejects(db.put('k', 'new'), { code: 'limit', message: /Nothing was saved.*daily limit of 10 shots/ });
  assert.equal(await db.get('k'), 'old'); assert.equal(ours(s).length, 2);
});

test('WWDB keeps to the pace of a free account by itself, and tells the user when it waits', async () => {
  const s = newSim(), waits = [], db = await open(s, { onWait: ms => waits.push(ms) });
  for (let d = 0; d < 6; d++) { s.clock.advance(DAY); await db.put(`k${d}`, d); }
  for (let i = 0; i < 6; i++) await db.list();
  assert.ok(waits.length > 0 && waits.every(ms => ms > 0 && ms <= 10 * MINUTE));
  assert.equal(s.log.filter(r => r.status === 429).length, 0);
});

test('repeated requests count towards the pace too', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  s.clock.advance(DAY);
  s.fail('drop after', 'drop after', null, 'drop after', 'drop after');
  for (let i = 0; i < 6; i++) await db.get('k');
  assert.equal(s.log.filter(r => r.status === 429).length, 0);
});

test('a Premium account isn’t slowed down', async () => {
  const s = newSim(), waits = [];
  s.state.me.premium = true;
  const db = await open(s, { onWait: ms => waits.push(ms) });
  await db.put('k', 'v');
  for (let i = 0; i < 15; i++) await db.get('k');
  assert.deepEqual(waits, []);
});

test('a 429 is waited out as told, but not until midnight', async () => {
  const s = newSim(), waits = [], db = await open(s, { onWait: ms => waits.push(ms) });
  s.clock.advance(DAY);
  s.fail(null, null, 429); // the upload, after the list and the cover
  await db.put('k', 'v');
  assert.deepEqual(waits, [30_000]); assert.equal(await db.get('k'), 'v'); assert.equal(records(s).length, 1);
  s.clock.advance(DAY);
  waits.length = 0;
  const spent = { error: 'Too many requests. Rate limit of 200 requests per day reached.', retry_after: 40_000 };
  let on = false;
  const capped = await open(s, { onWait: ms => waits.push(ms), fetch: (url, o) => (on ? Response.json(spent, { status: 429, headers: { 'Retry-After': '40000' } }) : s.fetch(url, o)) });
  on = true;
  await assert.rejects(capped.get('k'), { code: 'limit', message: /200 requests per day/ });
  assert.deepEqual(waits, []);
});

test('the thirteenth record is refused, while existing ones can still change', async () => {
  const s = newSim(), db = await open(s);
  for (let i = 0; i < LIMITS.records; i++) { s.clock.advance(DAY / 2); await db.put(`k${i}`, i); }
  s.clock.advance(DAY);
  const before = uploads(s);
  await assert.rejects(db.put('one more', 1), { code: 'limit', message: /up to 12 records/ });
  assert.equal(uploads(s), before);
  await db.put('k0', 'changed');
  assert.equal(await db.get('k0'), 'changed');
});

// ---------- the month ----------

test('opening the database now and then keeps it alive on a free account', async () => {
  const s = newSim(), usage = inMemory(), first = await open(s, { usage });
  for (let i = 0; i < 3; i++) await first.put(`k${i}`, `value ${i}`);
  const born = new Set(ours(s).map(x => x.id));
  for (let d = 0; d < 12; d++) { s.clock.advance(6 * DAY); await open(s, { usage }); } // 72 days
  const db = await open(s, { usage });
  for (let i = 0; i < 3; i++) assert.equal(await db.get(`k${i}`), `value ${i}`);
  assert.equal(ours(s).length, 4, 'every renewed shot replaced its original');
  assert.ok(ours(s).every(x => !born.has(x.id)));
  await db.erase();
  assert.equal(ours(s).length, 0);
});

test('a shot is renewed two weeks after upload, not before, and never on Premium', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const before = uploads(s);
  s.clock.advance(13 * DAY); await open(s);
  assert.equal(uploads(s), before);
  s.clock.advance(2 * DAY);
  s.state.me.premium = true; await open(s);
  assert.equal(uploads(s), before);
  s.state.me.premium = false; s.state.me.hideTimes = true; // then only the time of the last change is known
  await open(s);
  assert.equal(uploads(s), before + 2);
  await open(s);
  assert.equal(uploads(s), before + 2); assert.equal(ours(s).length, 2);
});

test('renewals come a few a day, cover first, and a save says how many are waiting', async () => {
  const s = newSim(), usage = inMemory();
  const first = await open(s, { usage });
  for (let i = 0; i < 6; i++) { await first.put(`k${i}`, i); if (i % 3 === 2) s.clock.advance(DAY); }
  s.clock.advance(20 * DAY);
  const [cover] = covers(s), before = uploads(s), db = await open(s, { usage });
  assert.equal(uploads(s), before + LIMITS.renewalsPerDay);
  assert.notEqual(covers(s)[0].id, cover.id); assert.equal(covers(s)[0].title, cover.title);
  assert.match((await db.put('k0', 'new')).warning, /4 older shots have not been renewed yet/);
  await assert.rejects(db.put('k0', 'newer'), { code: 'limit' });
  for (let d = 0; d < 2; d++) { s.clock.advance(DAY); await open(s, { usage }); }
  s.clock.advance(9 * DAY); // past the month of every original
  const later = await open(s, { usage });
  assert.deepEqual((await later.list()).map(r => r.value).sort(), [1, 2, 3, 4, 5, 'new']);
});

test('the cover is renewed first, even if records are older', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage });
  for (let i = 0; i < 3; i++) await db.put(`k${i}`, i);
  s.clock.advance(DAY); await db.put('k3', 3);
  const [cover] = covers(s);
  cover.start = cover.updated = cover.created = s.clock.now() + 1000;
  s.clock.advance(15 * DAY); await open(s, { usage });
  assert.notEqual(covers(s)[0].id, cover.id);
});

test('an original is kept when its renewed copy does not read back the same', async () => {
  const s = newSim(), first = await open(s);
  await first.put('k', 'v');
  s.clock.advance(15 * DAY);
  const old = new Set(ours(s).map(x => x.id)), before = uploads(s);
  const fetch = async (url, o = {}) => {
    const r = await s.fetch(url, o), id = String(url).split('/').at(-1);
    if ((o.method ?? 'GET') !== 'GET' || !r.ok || !/^[0-9a-f-]{36}$/.test(id) || old.has(id)) return r;
    const data = await r.json();
    data.data.espresso_flow = data.data.espresso_flow.map(f => Math.round(f));
    return Response.json(data);
  };
  assert.equal(await (await open(s, { fetch })).get('k'), 'v');
  assert.equal(uploads(s), before + 1, 'it stops after the first bad copy');
  assert.deepEqual(new Set(ours(s).map(x => x.id)), old);
});

test('a database nobody opened for a month is reported, not quietly replaced', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage });
  await db.put('k', 'v');
  s.clock.advance(40 * DAY);
  const before = uploads(s);
  await assert.rejects(open(s, { usage }), e => e.code === 'missing' && e.startOver && /no longer lists/.test(e.message));
  assert.equal(uploads(s), before);
  s.state.me.premium = true; // nothing was deleted, and Premium lists it again
  assert.equal(await (await open(s, { usage })).get('k'), 'v');
  s.state.me.premium = false;
  s.clock.advance(40 * DAY);
  const again = make(s, { usage });
  await assert.rejects(again.connect('passphrase'), { startOver: true });
  await again.startOver('new pass');
  assert.deepEqual(await again.list(), []);
});

test('erasing forgets the date, so setting up again later just works', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage });
  await db.erase();
  assert.equal(usage.get().seen, null);
  s.clock.advance(40 * DAY);
  await open(s, { usage });
  assert.equal(covers(s).length, 1);
});

test('a record deleted in another window during its renewal stays deleted', async () => {
  // Before the copy is made, before it is read, and just before the original is deleted.
  for (const when of [(m, u) => m === 'POST', (m, u) => m === 'DELETE' && !u.endsWith('0'.repeat(12))]) {
    const s = newSim(), other = await open(s);
    await other.put('k', 'v');
    s.clock.advance(DAY);
    covers(s)[0].start = covers(s)[0].updated = covers(s)[0].created = s.clock.now() + 14 * DAY; // only the record is due
    s.clock.advance(14 * DAY);
    const db = await open(s, { fetch: before(s, when, async () => assert.equal(await other.delete('k'), true)) });
    assert.equal(await db.get('k'), undefined); assert.equal(records(s).length, 0);
  }
});

test('a record deleted just as its original goes is found under its new id', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'v');
  covers(s)[0].start = covers(s)[0].updated = covers(s)[0].created = s.clock.now() + 15 * DAY;
  s.clock.advance(15 * DAY);
  // Window a has read the list. Before its delete arrives, window b renews the record from start to end.
  const db = await open(newOld(s), { fetch: before(s, m => m === 'DELETE', () => open(s)) });
  assert.equal(await db.delete('k'), true);
  assert.equal(records(s).length, 0);
});
// The same simulator, for a window that opened before anything was due.
function newOld(s) { return { ...s, token: s.token, fetch: s.fetch, clock: { ...s.clock, now: () => s.clock.now() - 14 * DAY } }; }

test('two windows renewing at once end with one copy of each', async () => {
  const s = newSim(), first = await open(s);
  await first.put('k', 'v');
  s.clock.advance(15 * DAY);
  const a = await open(s, { fetch: before(s, m => m === 'DELETE', () => open(s)) });
  assert.equal(await a.get('k'), 'v');
  assert.deepEqual([records(s).length, covers(s).length], [1, 1]);
});

test('a renewal that loses its connection loses nothing, and the spare copy goes later', async () => {
  for (let step = 0; step < 10; step++) for (const trouble of ['drop', 'drop after', 503]) {
    const s = newSim(), usage = inMemory(), first = await open(s, { usage });
    await first.put('k', 'v');
    s.clock.advance(15 * DAY);
    s.fail(...Array(step + 2).fill(null), trouble, trouble, trouble);
    const db = make(s, { usage });
    await db.connect('passphrase').catch(e => assert.ok(['network', 'visualizer', 'limit'].includes(e.code), e.stack));
    s.fail();
    for (let d = 0; d < 3; d++) { s.clock.advance(DAY); await open(s, { usage }); }
    assert.equal(await (await open(s, { usage })).get('k'), 'v', `${step} ${trouble}`);
    assert.deepEqual([records(s).length, covers(s).length], [1, 1], `${step} ${trouble}`);
  }
});

test('a damaged shot is not copied, and is still reported as damaged', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  s.tamper('edit', records(s)[0].id);
  s.clock.advance(15 * DAY);
  const again = await open(s);
  await assert.rejects(again.get('k'), { code: 'damaged' }); assert.equal(records(s).length, 1);
});

// ---------- lists, damage and other windows ----------

test('a sample edited, removed, added, rounded or turned into text is damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [shot] = records(s), clean = structuredClone(shot);
  const cases = {
    'edited': d => { d.data.espresso_flow[4] = d.data.espresso_flow[4] > 2 ? 1.5 : 2.5; },
    'removed': d => [d.timeframe, d.data.espresso_pressure, d.data.espresso_flow].forEach(c => c.pop()),
    'added': d => { d.timeframe.push(d.timeframe.length / 4); d.data.espresso_pressure.push(7); d.data.espresso_flow.push(2); },
    'rounded': d => { d.data.espresso_pressure = d.data.espresso_pressure.map(p => Math.round(p * 10) / 10); },
    'text': d => { d.data.espresso_pressure = d.data.espresso_pressure.map(String); },
    'no flow': d => { delete d.data.espresso_flow; },
    'nothing at all': d => { d.data = {}; d.timeframe = []; },
    'another record’s curves': d => Object.assign(d, { data: covers(s)[0].data, timeframe: covers(s)[0].timeframe }),
  };
  for (const [what, hurt] of Object.entries(cases)) {
    Object.assign(shot, structuredClone(clean)); hurt(shot);
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  Object.assign(shot, clean);
  assert.equal(await db.get('k'), 'v');
});

test('if Visualizer ever rounds the curves, no save counts and nothing is left behind', async () => {
  const s = newSim(), rounding = rewrite(s, (m, u) => m === 'GET' && /shots\/[0-9a-f-]{36}$/.test(u), d => { d.data.espresso_pressure = d.data.espresso_pressure.map(p => Math.round(p * 10) / 10); });
  await assert.rejects(open(s, { fetch: rounding }), { code: 'visualizer', message: /did not return the same pieces/ });
  assert.equal(ours(s).length, 0);
});

test('long lists are read to the last page, and a list that shifts is read again', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const me = s.state.me.id, extra = i => ({ ...s.state.shots[0], id: `e${i}`, user: me, title: `WWDB fan club ${i}`, start: s.clock.now() + i * 1000 + DAY, created: s.clock.now(), sha: `e${i}` });
  for (let i = 0; i < 230; i++) s.state.shots.push(extra(i));
  s.clock.advance(DAY);
  const from = s.log.length;
  assert.equal(await db.get('k'), 'v');
  assert.equal(s.log.slice(from).filter(r => r.path.endsWith('/shots')).length, 3);
  s.clock.advance(DAY);
  // One of the first shots is deleted between two pages, which would hide a shot at the edge.
  let on = false;
  const shifting = await open(s, { fetch: before(s, (m, u) => on && isList(m, u) && u.includes('page=2'), () => { s.state.shots = s.state.shots.filter(x => x.id !== 'e229'); }) });
  on = true;
  assert.equal(await shifting.get('k'), 'v');
  // And if it never settles, there is no answer rather than a wrong one.
  let n = 1000;
  const restless = make(s, { fetch: async (url, o = {}) => { if (isList(o.method ?? 'GET', String(url))) s.state.shots.push(extra(n++)); return s.fetch(url, o); } });
  s.clock.advance(DAY);
  await assert.rejects(restless.connect('passphrase'), { code: 'visualizer', message: /keep changing/ });
});

test('shots with the same start time are all found, though their order changes', async () => {
  const s = newSim(), db = await open(s);
  await db.put('a', 1); await db.put('b', 2);
  for (const x of s.state.shots) x.start = 0;
  for (let i = 0; i < 5; i++) assert.equal((await db.list()).length, 2);
});

test('a dropped connection at any step of a save gives the old value, the new one, or an error', async () => {
  for (let step = 0; step < 10; step++) for (const trouble of ['drop', 'drop after', 500, 503]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(DAY);
    s.fail(...Array(step).fill(null), trouble, trouble, trouble);
    const result = await db.put('k', 'new').then(() => 'saved', e => { assert.ok(e.code, e.stack); return e.message; });
    s.fail();
    const got = await (await open(s)).get('k'), what = `${step} ${trouble}: ${result}`;
    assert.ok(got === 'new' || (got === 'old' && result !== 'saved'), what);
    if (/^Nothing was saved/.test(result)) assert.equal(got, 'old', what);
    // A later save leaves one shot for the record, and sweeps up the rest once it is a day old.
    s.clock.advance(2 * DAY);
    await db.put('k', 'later');
    assert.equal(ours(s).length, 2, what);
  }
});

test('an upload is never sent twice, even if its reply is lost', async () => {
  const s = newSim(), db = await open(s);
  s.clock.advance(DAY);
  const before = uploads(s);
  s.fail(null, null, 'drop after'); // the upload, after the list and the cover
  await assert.rejects(db.put('k', 'v'), { code: 'network', message: /Nothing was saved/ });
  assert.equal(uploads(s), before + 1);
  assert.equal(records(s).length + s.state.shots.filter(x => /^WWDB writing/.test(x.title)).length, 0, 'found by its name and removed');
});

test('two windows saving the same record never both win silently', async () => {
  const s = newSim(), a = await open(s), b = await open(s);
  await a.put('k', 'start');
  const results = await Promise.all([a.put('k', 'from a'), b.put('k', 'from b')].map(p => p.then(() => 'saved', e => e.code)));
  const got = await (await open(s)).get('k');
  assert.ok(results.every(r => ['saved', 'conflict'].includes(r)), results.join());
  if (!results.includes('saved')) assert.equal(got, 'start');
  else assert.equal(got, results[0] === 'saved' && results[1] !== 'saved' ? 'from a' : results[1] === 'saved' && results[0] !== 'saved' ? 'from b' : got);
  assert.notEqual(got, undefined);
});

test('starting over stops if another window finishes its set-up during a wait', async () => {
  const s = newSim();
  await open(s);
  s.tamper('edit', covers(s)[0].id);
  s.clock.advance(MINUTE);
  const other = { ...covers(s)[0], id: 'other', title: `WWDB writing 00000001 ${Math.floor(s.clock.now() / 1000).toString(36)}`, sha: 'other' };
  s.state.shots.push(other);
  let waits = 0;
  const db = make(s, { wait: async ms => { if (!waits++) other.title = 'WWDB cover 00000001'; await s.clock.sleep(ms); } });
  await assert.rejects(db.connect('passphrase'), { startOver: true });
  for (let i = 0; i < 2; i++) await db.call('https://visualizer.coffee/api/me'); // so that the first delete has to wait
  assert.equal(waits, 0);
  await assert.rejects(db.startOver('passphrase'), { code: 'conflict', message: /stopped deleting/ });
  assert.ok(waits > 0); assert.ok(s.state.shots.includes(other)); assert.equal(covers(s).length, 2);
});

test('two windows setting up at once never leave two covers', async () => {
  const s = newSim(), results = await Promise.all([make(s), make(s)].map(db => db.connect('passphrase').then(() => 'open', e => e.code)));
  assert.ok(results.every(r => ['open', 'conflict'].includes(r)), results.join());
  assert.ok(covers(s).length <= 1);
  s.clock.advance(DAY);
  await (await open(s)).put('k', 'v');
  assert.equal(covers(s).length, 1);
});
