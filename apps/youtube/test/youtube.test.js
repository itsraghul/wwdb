import test from 'node:test';
import assert from 'node:assert/strict';
import { contract } from '../../../test/contract.js';
import { virtualClock } from '../../../sim/kit.js';
import { youtubeSim } from '../../../sim/youtube.js';
import { PRACTICE_VIDEOS } from '../../../sim/practice-videos.js';
import { inMemory } from '../../../src/usage.js';
import { YouTubeBackend, LIMITS } from '../src/youtube-backend.js';

const HOUR = 3_600_000, DAY = 24 * HOUR, { rows } = PRACTICE_VIDEOS;
// Google's pages disagree about repeats, so everything here runs against the stricter reading.
const newSim = (at, options) => youtubeSim({ clock: virtualClock(at), duplicates: false, ...options });
const make = (s, more = {}) => new YouTubeBackend({ alphabet: PRACTICE_VIDEOS, practice: true, getToken: () => s.token, fetch: s.fetch, wait: s.clock.sleep, now: s.clock.now, ...more });
const ownStuff = s => structuredClone(s.state.playlists.filter(p => !p.title.startsWith('WWDB')));
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const records = s => s.state.playlists.filter(p => /^WWDB [0-9a-f]{24}-/.test(p.title));
const sent = (s, method, what) => s.log.filter(x => x.method === method && x.path.endsWith('/' + what)).length;
const biggest = 'x'.repeat(LIMITS.recordBytes - '{"k":"k","v":""}'.length);
// Answers some requests in place of the simulator. `swap` returns a Response, new options, or nothing.
const between = (s, swap) => async (url, o) => { const r = await swap(url, o); return r instanceof Response ? r : s.fetch(url, r ?? o); };
const problem = (status, reason) => new Response(JSON.stringify({ error: { code: status, message: 'No.', errors: [{ domain: 'youtube', reason, message: 'No.' }] } }), { status });
const adding = (url, o) => o.method === 'POST' && url.includes('/playlistItems');

contract('YouTube', { sim: () => newSim(), make, big: 80, ownStuff });

test('a video that has gone is written as a spare, paid for once, and read back', async () => {
  const s = newSim(), a = await open(s);
  s.state.gone = rows.map(r => r[0]);
  s.clock.advance(DAY);
  const { videos } = await a.put('k', 'one');
  assert.ok(videos.every(v => rows.some(r => r[1] === v.id) && v.title));
  assert.deepEqual(records(s)[0].items.map(x => x.videoId), videos.map(v => v.id));
  assert.equal(await a.get('k'), 'one'); assert.equal(await (await open(s)).get('k'), 'one');
  const wasted = () => s.log.filter(x => x.path.endsWith('/playlistItems') && x.status === 404).length, before = wasted();
  s.clock.advance(DAY);
  const again = await a.put('k', 'one'), known = new Set(videos.map(v => v.id));
  assert.equal(wasted() - before, again.videos.filter(v => !known.has(v.id)).length);
});
test('a record stays readable when its videos disappear later', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'still here');
  s.state.gone = rows.flat();
  assert.equal(await a.get('k'), 'still here');
  s.clock.advance(DAY);
  await assert.rejects(a.put('k', 'new'), /Nothing was saved.*new video list/);
  assert.equal(await a.get('k'), 'still here');
});
test('a main video and its own spare in one playlist are an error', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 1);
  const { items } = records(s)[0], row = rows.find(r => r[0] === items[0].videoId);
  items[3].videoId = row[2];
  await assert.rejects(a.get('k'), { code: 'damaged' });
});
test('another video list is refused by name, and an edited description is damage', async () => {
  const s = newSim(), a = await open(s), other = { ...PRACTICE_VIDEOS, version: 7, rows: rows.toReversed() };
  await a.put('k', 1);
  await assert.rejects(make(s, { alphabet: other }).connect('passphrase'), { code: 'version', message: /video list 0.*list 7/ });
  records(s)[0].description = records(s)[0].description.replace('list 0', 'list 7');
  await assert.rejects(a.get('k'), { code: 'version', message: /video list 7/ });
  assert.match((await a.list())[0].error, /video list 7/);
  for (const text of ['', 'My favourites', 'Made by WWDB with video list 07. Changing this playlist breaks it.']) {
    records(s)[0].description = text;
    await assert.rejects(a.get('k'), { code: 'damaged' });
  }
});
test('made-up practice videos and broken lists are refused', () => {
  const s = newSim();
  assert.throws(() => make(s, { practice: false }), /practice/);
  assert.throws(() => make(s, { alphabet: undefined }), { code: 'input' });
  for (const bad of [rows.slice(1), [rows[1], ...rows.slice(1)], [rows[0].slice(1), ...rows.slice(1)]]) assert.throws(() => make(s, { alphabet: { ...PRACTICE_VIDEOS, rows: bad } }), { code: 'input' });
  make(s, { practice: false, alphabet: { ...PRACTICE_VIDEOS, version: 1 } });
});

test('setting up and a first save of the largest record fit in one day, and the count matches YouTube’s', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage });
  const agree = () => assert.equal(a.quotaLeft(), s.quota.limit - s.quota.used);
  agree(); assert.ok(s.quota.used <= 1155, String(s.quota.used));
  await a.put('k', biggest);
  agree(); assert.ok(s.quota.used <= 8162, String(s.quota.used));
  assert.equal(await a.get('k'), biggest);
  agree();
  assert.deepEqual(Object.keys(usage.get()).sort(), ['bytes', 'day', 'quotaDay', 'units']);
  assert.equal(usage.get().bytes, LIMITS.recordBytes);
});
test('a save that does not fit in today’s units is refused before anything is written, until midnight Pacific time', async () => {
  // Clocks change on 14 March 2027: that day starts at 08:00 UTC and ends at 07:00.
  const s = newSim(Date.UTC(2027, 2, 14, 8, 0)), usage = inMemory(), a = await open(s, { usage });
  await a.put('k', biggest);
  const before = JSON.stringify(s.state.playlists), writes = () => s.log.filter(x => x.method !== 'GET').length, count = writes();
  const left = a.quotaLeft() - 2; // looking at the playlists and at the cover costs one each
  await assert.rejects(a.put('k', 'y'.repeat(80)), { code: 'limit', message: new RegExp(`${left} of today's 10000 are left`) });
  s.clock.advance(Date.UTC(2027, 2, 15, 6, 59) - s.clock.now());
  await assert.rejects((await open(s, { usage })).put('k', 'y'.repeat(80)), { code: 'limit' }); // a reload remembers
  assert.equal(writes(), count); assert.equal(JSON.stringify(s.state.playlists), before);
  s.clock.advance(60_000);
  assert.equal(a.quotaLeft(), LIMITS.quota);
  await a.put('k', 'y'.repeat(80));
  // In autumn the day is an hour longer.
  s.clock.advance(Date.UTC(2027, 10, 8, 7, 0) - s.clock.now());
  await a.get('k');
  assert.ok(a.quotaLeft() < LIMITS.quota);
  s.clock.advance(HOUR);
  assert.equal(a.quotaLeft(), LIMITS.quota);
});
test('a setup or a clear-out that does not fit today is refused whole', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage });
  await a.put('k', 1);
  const spend = left => usage.set({ ...usage.get(), units: LIMITS.quota - left });
  spend(80);
  await assert.rejects(a.erase(), { code: 'limit' });
  assert.equal(s.view().length, 2); assert.equal(await a.get('k'), 1);
  const t = newSim(), b = make(t, { usage });
  spend(1100);
  await assert.rejects(b.connect('passphrase'), { code: 'limit' });
  assert.equal(t.view().length, 0); assert.equal(sent(t, 'POST', 'playlists'), 0);
});
test('when missing videos use up the slack, the save stops with units to spare', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage });
  await a.put('k', 'old');
  s.clock.advance(DAY);
  await a.get('k'); // starts the new day's count
  s.state.gone = rows.map(r => r[0]);
  usage.set({ ...usage.get(), units: 5500 });
  await assert.rejects(a.put('k', 'a value that is quite a bit longer'), { code: 'limit', message: /Nothing was saved.*rest of this save/ });
  assert.ok(a.quotaLeft() > 0);
  assert.equal(s.view().length, 2);
  assert.equal(await a.get('k'), 'old');
});
test('YouTube running out part-way leaves the old value, and tomorrow puts everything right', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'old');
  for (const after of [0, 49, 50, 1000, 2250, 2545]) {
    s.clock.advance(DAY);
    s.state.quota = { day: '', used: 0, limit: after }; // another window or browser has used the rest
    await assert.rejects(a.put('k', 'new'), { code: 'limit', message: /no quota left today/ }, String(after));
    assert.equal(a.quotaLeft(), 0);
    const calls = s.log.filter(x => x.method !== 'GET').length;
    s.state.quota.limit = LIMITS.quota;
    await assert.rejects(a.put('k', 'new'), { code: 'limit', message: /0 of today/ });
    assert.equal(s.log.filter(x => x.method !== 'GET').length, calls);
    assert.equal(await a.get('k'), 'old');
  }
  s.clock.advance(DAY);
  await a.put('k', 'new');
  assert.equal(await a.get('k'), 'new'); assert.equal(s.view().length, 2);
});

test('a playlist that is not private, or loses its description, gets no videos and is removed', async () => {
  for (const change of [b => { b.status.privacyStatus = 'public'; }, b => { delete b.status.privacyStatus; b.status = { privacyStatus: 'unlisted' }; }, b => { b.snippet.description = ''; }]) {
    const s = newSim(), a = await open(s), calls = sent(s, 'POST', 'playlistItems');
    let on = true;
    const b = make(s, { fetch: between(s, (url, o) => { if (on && o.method === 'POST' && url.includes('/playlists?')) { const body = JSON.parse(o.body); change(body); return { ...o, body: JSON.stringify(body) }; } }) });
    await b.connect('passphrase');
    await assert.rejects(b.put('k', 1), { code: 'youtube', message: /Nothing was saved/ });
    assert.equal(sent(s, 'POST', 'playlistItems'), calls); assert.equal(s.view().length, 1);
    on = false;
    await b.put('k', 1); assert.equal(await a.get('k'), 1);
  }
});
test('records stay private and keep their video list through the rename', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 1);
  assert.ok(s.state.playlists.filter(p => p.title.startsWith('WWDB')).every(p => p.privacyStatus === 'private' && /video list 0\./.test(p.description)));
  // If the rename lost the description, the record could never be opened, so the old one must survive.
  const b = make(s, { fetch: between(s, (url, o) => { if (o.method === 'PUT') { const body = JSON.parse(o.body); delete body.snippet.description; return { ...o, body: JSON.stringify(body) }; } }) });
  await b.connect('passphrase');
  await assert.rejects(b.put('k', 2), /Nothing was saved/);
  assert.equal(await a.get('k'), 1);
});
test('an unexpected "already in the playlist" is explained and leaves nothing half-saved', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'old');
  let added = 0;
  const b = make(s, { fetch: between(s, (url, o) => adding(url, o) && ++added === 6 ? problem(409, 'videoAlreadyInPlaylist') : null) });
  await b.connect('passphrase');
  await assert.rejects(b.put('k', 'new'), { code: 'youtube', message: /Nothing was saved.*already in the playlist/ });
  assert.equal(added, 6, 'not retried');
  assert.equal(s.view().length, 2); assert.equal(await a.get('k'), 'old');
});
test('a video put in the wrong place stops the save at once', async () => {
  const s = newSim(), a = await open(s), calls = sent(s, 'POST', 'playlistItems');
  const b = make(s, { fetch: between(s, (url, o) => { if (adding(url, o)) { const body = JSON.parse(o.body); body.snippet.position = 0; return { ...o, body: JSON.stringify(body) }; } }) });
  await b.connect('passphrase');
  await assert.rejects(b.put('k', 1), /wrong place/);
  assert.equal(sent(s, 'POST', 'playlistItems'), calls + 2);
  await a.put('k', 1);
});
test('long lists are read page by page, and only WWDB’s exact names are touched', async () => {
  const s = newSim(), blank = s.state.playlists[0];
  const mine = [...Array(130).keys()].map(i => ({ ...blank, id: `PLmine${i}`, title: `WWDB writing notes ${i}`, items: [] }));
  s.state.playlists.push(...mine.slice(0, 65));
  const a = await open(s);
  await a.put('k', biggest);
  s.state.playlists.push(...mine.slice(65));
  const b = await open(s), calls = sent(s, 'GET', 'playlistItems');
  assert.equal(await b.get('k'), biggest);
  assert.equal(sent(s, 'GET', 'playlistItems') - calls, 3);
  await b.erase();
  assert.equal(s.state.playlists.length, 131);
  const stuck = make(s, { fetch: async () => new Response(JSON.stringify({ items: [], nextPageToken: 'same' })) });
  await assert.rejects(stuck.connect('passphrase'), /same page twice/);
});
test('each kind of refusal is told apart', async () => {
  const s = newSim(), body = reason => ({ error: { errors: [{ reason }], message: 'See <a href="/x">quota</a>.' } });
  for (const [status, reason, expected] of [
    [403, 'quotaExceeded', 'spent'], [403, 'rateLimitExceeded', 'slow'], [429, 'RATE_LIMIT_EXCEEDED', 'slow'], [401, 'authError', 'auth'], [401, 'youtubeSignupRequired', null],
    [403, 'insufficientPermissions', null], [403, 'playlistForbidden', null], [404, 'videoNotFound', 'missing'], [500, 'internalError', null],
  ]) assert.equal(make(s).refusal(status, body(reason)), expected, reason);
  assert.equal(make(s).refusal(502, '<html>'), null);
  const answer = (status, reason) => make(s, { fetch: async () => new Response(JSON.stringify(body(reason)), { status }) }).connect('passphrase');
  await assert.rejects(answer(403, 'quotaExceeded'), { code: 'limit', message: /See quota\./ });
  await assert.rejects(answer(401, 'youtubeSignupRequired'), { code: 'youtube', message: /no YouTube channel/ });
  await assert.rejects(answer(403, 'insufficientPermissions'), { code: 'youtube', message: /box ticked/ });
});

// ---------- lists that change or lag while they are read ----------
const looking = (url, o) => o.method === 'GET' && url.includes('/playlists?');
const later = url => url.includes('pageToken');
// Puts 50 of the user's own playlists in front, so WWDB's own start on the second page.
const crowd = (s, count = 50) => { const blank = s.state.playlists[0]; for (let i = 0; i < count; i++) s.state.playlists.push({ ...blank, id: `PLfront${i}`, title: `Mine ${i}`, items: [] }); };
const dropOne = s => s.state.playlists.splice(s.state.playlists.findIndex(p => p.id.startsWith('PLfront')), 1);
// Lets a request through, then changes the reply.
const altered = (s, change) => between(s, async (url, o) => { const r = await s.fetch(url, o), text = await r.text(), data = text && JSON.parse(text); if (r.ok && data) change(data, url, o); return new Response(text ? JSON.stringify(data) : null, { status: r.status }); });

test('a playlist deleted or added between pages never hides a record', async () => {
  for (const change of [dropOne, s => s.state.playlists.push({ ...s.state.playlists[0], id: 'PLfrontNew', title: 'New', items: [] })]) for (const job of ['get', 'list']) {
    const s = newSim(), a = await open(s);
    await a.put('k', 'here');
    crowd(s);
    let once = true;
    const b = make(s, { fetch: between(s, (url, o) => { if (armed && once && looking(url, o) && later(url)) { once = false; change(s); } }) });
    let armed = false;
    await b.connect('passphrase');
    armed = true;
    if (job === 'get') assert.equal(await b.get('k'), 'here'); else assert.deepEqual((await b.list()).map(r => r.value), ['here']);
    assert.equal(once, false);
  }
});
test('a list that never settles is an error, not a short list', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'here');
  crowd(s, 120);
  let armed = false;
  const b = make(s, { fetch: between(s, (url, o) => { if (armed && looking(url, o) && later(url)) dropOne(s); }) });
  await b.connect('passphrase');
  armed = true;
  for (const job of [() => b.get('k'), () => b.list(), () => b.put('k', 'new'), () => b.delete('k')]) await assert.rejects(job(), { code: 'youtube', message: /kept changing/ });
  assert.equal(await a.get('k'), 'here');
});
test('a missing video is damage, one sent twice counts once, and YouTube’s own count is not trusted', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 1);
  const reading = change => { const b = make(s, { fetch: altered(s, (data, url) => { if (armed && url.includes('/playlistItems?')) change(data); }) }); let armed = false; return b.connect('passphrase').then(() => { armed = true; return b; }); };
  assert.equal(await (await reading(d => { d.pageInfo.totalResults++; })).get('k'), 1);
  await assert.rejects((await reading(d => { d.items.pop(); })).get('k'), { code: 'damaged' });
  assert.equal(await (await reading(d => { d.items.push(d.items[0]); })).get('k'), 1);
});

test('wrong totals never lock anyone out when the list fits on one page', async () => {
  for (const wrong of [d => { d.pageInfo.totalResults += 3; }, d => { d.pageInfo.totalResults = 0; }, d => { delete d.pageInfo; }]) {
    const s = newSim(), b = make(s, { fetch: altered(s, (data, url, o) => { if (o.method === 'GET') wrong(data); }) });
    await b.connect('passphrase');
    await b.put('k', 'old'); await b.put('k', 'new'); await b.connect('passphrase');
    assert.equal(await b.get('k'), 'new'); assert.deepEqual((await b.list()).map(r => r.value), ['new']);
    assert.equal(await b.delete('k'), true);
    await b.erase();
    assert.equal(s.view().length, 0);
  }
});
test('a save that check() lets through fits in the quota even when every list is slow and wrong at first', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage });
  await a.put('k', 'old');
  crowd(s);
  s.clock.advance(DAY);
  // Each look at the playlists needs three tries, and the new name takes five looks to appear.
  let on = false, tries = 0, looks = 0, renamed = null;
  const b = make(s, { usage, fetch: altered(s, (data, url, o) => {
    if (o.method === 'PUT') renamed = data.id;
    if (!on || !looking(url, o)) return;
    if (!later(url)) { tries++; if (tries % 3 === 0 && renamed) looks++; }
    if (tries % 3 !== 0) data.pageInfo.totalResults++;
    else if (looks < 6) for (const p of data.items) if (p.id === renamed) p.snippet.title = 'WWDB writing 00000000 0';
  }) });
  await b.connect('passphrase');
  const setLeft = left => usage.set({ ...usage.get(), units: LIMITS.quota - left });
  setLeft(300);
  const need = Number(/needs up to (\d+)/.exec((await a.put('k', 'new').catch(e => e)).message)[1]);
  on = true;
  setLeft(need + 7 - 1); // its first look costs six here, and the cover one
  await assert.rejects(b.put('k', 'new'), { code: 'limit', message: /^This save/ });
  assert.equal(s.view().length, 2);
  tries = 0;
  setLeft(need + 7);
  const saved = await b.put('k', 'new');
  assert.equal(saved.warning, undefined); assert.equal(looks, 6);
  assert.ok(b.quotaLeft() >= 100, `${b.quotaLeft()} left`);
  assert.equal(await a.get('k'), 'new'); assert.equal(s.view().length, 2);
});
test('erasing pays once for each playlist, even while deleted ones still show', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage }), gone = [];
  await a.put('a', 1); await a.put('b', 2);
  const before = s.state.playlists.filter(p => /^WWDB [0-9a-f]{24}-/.test(p.title)).map(p => p.id);
  const b = make(s, { usage, fetch: altered(s, (data, url, o) => {
    if (!looking(url, o) || records(s).length) return;
    for (const p of ghosts) data.items.push(p);
    data.pageInfo.totalResults += ghosts.length;
  }) });
  const ghosts = (await (await s.fetch('https://youtube.googleapis.com/youtube/v3/playlists?part=snippet,status&mine=true&maxResults=50', { headers: { Authorization: `Bearer ${s.token}` } })).json()).items.filter(p => before.includes(p.id));
  await b.connect('passphrase');
  const deletes = sent(s, 'DELETE', 'playlists');
  usage.set({ ...usage.get(), units: LIMITS.quota - 160 });
  await b.erase();
  assert.equal(sent(s, 'DELETE', 'playlists') - deletes, 3);
  assert.equal(s.view().length, 0);
});
test('sweeping leftovers counts against the save that follows', async () => {
  const s = newSim(), usage = inMemory(), a = await open(s, { usage }), blank = s.state.playlists[0];
  await a.put('k', 'old');
  const old = Math.floor((s.clock.now() - 2 * DAY) / 1000).toString(36);
  const litter = n => { for (let i = 0; i < n; i++) s.state.playlists.push({ ...blank, id: `PLleft${i}`, title: `WWDB writing 0000000${i} ${old}`, items: [] }); };
  const setLeft = left => usage.set({ ...usage.get(), units: LIMITS.quota - left });
  setLeft(300);
  const need = Number(/needs up to (\d+)/.exec((await a.put('k', 'new').catch(e => e)).message)[1]);
  litter(3);
  setLeft(need + 100);
  await assert.rejects(a.put('k', 'new'), { code: 'limit', message: /^This save/ });
  assert.equal(s.view().length, 2);
  litter(3);
  setLeft(120);
  await assert.rejects(a.put('k', 'new'), { code: 'limit' });
  assert.ok(a.quotaLeft() > 0);
  assert.equal(await a.get('k'), 'old');
});
