// Runs against a simulator written from Google's documentation, never the real Google Calendar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CalendarBackend, LIMITS } from '../src/calendar-backend.js';
import { calendarSim } from '../../../sim/calendar.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';
import { inMemory } from '../../../src/usage.js';

const newSim = options => calendarSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new CalendarBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const ownStuff = s => structuredClone(s.state.calendars.filter(c => !c.app));
const record = s => s.state.calendars.find(c => /^WWDB [0-9a-f]{24}-/.test(c.summary));
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const DAY = 86_400_000;

contract('Google Calendar', { sim: newSim, make, big: 100, ownStuff });

// The simulator says this user owns everything, so these tests rewrite the calendar list on its way back.
const rewriteList = (s, change) => async (url, options) => {
  const r = await s.fetch(url, options);
  if (!r.ok || !String(url).includes('/calendarList')) return r;
  const data = await r.json();
  data.items.forEach(change);
  return Response.json(data);
};
const refuseWrites = (s, status, reason, times = Infinity) => async (url, options = {}) => {
  if ((options.method ?? 'GET') === 'GET' || times-- <= 0) return s.fetch(url, options);
  return Response.json({ error: { code: status, message: `Because ${reason}`, errors: [{ domain: 'usageLimits', reason }] } }, { status });
};

test('a save makes quiet meetings that say nothing about the data', async () => {
  const s = newSim(), db = await open(s);
  const { url, starts } = await db.put('k', 'hello');
  assert.match(url, /^https:\/\/calendar\.google\.com\//);
  const { events } = record(s);
  assert.deepEqual(events.map(e => new Date(e.start.at).toISOString()), starts);
  assert.ok(events.every((e, i) => e.transparency === 'transparent' && !e.attendees && e.end.at - e.start.at === 300_000 && Math.floor((e.start.at - Date.UTC(2027, 0, 1)) / DAY) === i));
  assert.deepEqual(s.state.alerts, []);
  const titles = () => record(s).events.map(e => e.summary), first = titles();
  await db.put('k', 'jello');
  assert.deepEqual(titles(), first);
});

test('lookalike calendars that are shared, primary or merely similar are never touched', async () => {
  const s = newSim(), old = Math.floor((s.clock.now() - DAY) / 1000).toString(36);
  const names = { shared: 'WWDB cover 00000000', managed: `WWDB writing 00000001 ${old}`, primary: 'WWDB cover 00000002', similar: `my WWDB writing 00000003 ${old}` };
  // Marked as made by the app, so that the simulator would let WWDB do its worst.
  for (const [id, summary] of Object.entries(names)) s.state.calendars.push({ id, summary, timeZone: 'UTC', version: 1, events: [], app: true });
  const fetch = rewriteList(s, c => {
    if (c.id === 'shared') Object.assign(c, { accessRole: 'writer', dataOwner: 'friend@example.com' });
    if (c.id === 'managed') c.dataOwner = 'friend@example.com'; // "owner" access to someone else's calendar
    if (c.id === 'primary') { c.primary = true; delete c.dataOwner; }
  });
  const lookalikes = () => structuredClone(s.state.calendars.filter(c => c.id in names)), before = lookalikes();
  const db = await open(s, { fetch });
  await db.put('k', 1); await db.put('k', 2);
  assert.equal((await db.list()).length, 1);
  await db.erase();
  assert.deepEqual(lookalikes(), before);
  assert.equal(s.state.calendars.length, 5);
});

test('if Google leaves out the owner of a WWDB calendar, nothing is written', async () => {
  const s = newSim(), db = await open(s), before = writes(s);
  await db.put('k', 1);
  const after = writes(s);
  assert.ok(after > before);
  await assert.rejects(make(s, { fetch: rewriteList(s, c => { delete c.dataOwner; }) }).connect('passphrase'), { code: 'calendar', message: /who owns/ });
  assert.equal(writes(s), after);
});

test('hidden calendars are still found', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  for (const c of s.state.calendars) if (c.app) c.hidden = true;
  assert.equal(await (await open(s)).get('k'), 'v');
});

test('times survive daylight saving and a calendar moved to another time zone', async () => {
  const s = newSim(), db = await open(s), value = 'x'.repeat(100); // 144 meetings from January reach past March's clock change
  await db.put('k', value);
  for (const zone of ['America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe']) {
    for (const c of s.state.calendars) c.timeZone = zone;
    assert.equal(await db.get('k'), value, zone);
    // Even if Google ignored the request for UTC and answered in local time.
    const local = (url, options) => s.fetch(String(url).replace('&timeZone=UTC', ''), options);
    assert.equal(await (await open(s, { fetch: local })).get('k'), value, zone);
  }
});

test('long lists are read to the last page', async () => {
  const s = newSim(), db = await open(s), value = 'y'.repeat(100);
  await db.put('k', value);
  for (let i = 0; i < 300; i++) s.state.calendars.splice(1, 0, { id: `c${i}`, summary: 'Holidays', timeZone: 'UTC', version: 1, events: [] });
  const from = s.log.length;
  assert.equal(await db.get('k'), value);
  assert.equal(s.log.slice(from).filter(r => r.path.endsWith('/calendarList')).length, 2);
  // Pages of 60 include an empty one in the middle.
  const small = (url, options) => s.fetch(String(url).replace('maxResults=250', 'maxResults=60'), options);
  assert.equal(await (await open(s, { fetch: small })).get('k'), value);
});

test('any meeting WWDB did not make counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const c = record(s), clean = structuredClone(c.events), day = n => Date.UTC(2027, 0, 1 + n), n = clean.length;
  const extra = (at, more = {}) => ({ id: 'extra', summary: 'Lunch', start: { at }, end: { at: at + 300_000 }, created: 0, updated: 0, ...more });
  const cases = {
    'one more day': () => c.events.push(extra(day(n))),
    'a second one on a day': () => c.events.push(extra(day(3) + 600_000)),
    'an exact copy': () => c.events.push({ ...c.events[2], id: 'copy' }),
    'before the first day': () => c.events.push(extra(day(-1))),
    'late in the evening': () => { c.events[4].start.at = day(4) + 23 * 3_600_000; },
    'off the five-minute grid': () => { c.events[4].start.at += 60_000; },
    'all day': () => c.events.push(extra(day(n), { start: { at: day(n), date: '2027-06-01' } })),
    'cancelled': () => { c.events[4].status = 'cancelled'; },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    c.events = structuredClone(clean);
    hurt();
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  c.events = clean;
  assert.equal(await db.get('k'), 'v');
  // The simulator has no repeating or special meetings, so add the marks Google documents to one that is otherwise right.
  for (const mark of [{ recurrence: ['RRULE:FREQ=DAILY'] }, { recurringEventId: 'x' }, { eventType: 'focusTime' }, { start: { dateTime: '2027-01-01T00:00:00' } }]) {
    const fetch = async (url, options) => {
      const r = await s.fetch(url, options);
      if (!on || !/\/events\?/.test(url)) return r;
      const data = await r.json();
      if (data.items[0]) Object.assign(data.items[0], mark);
      return Response.json(data);
    };
    let on = false;
    const marked = await open(s, { fetch });
    on = true;
    await assert.rejects(marked.get('k'), { code: 'damaged' }, JSON.stringify(mark));
  }
});

test("each of Google's refusals is told apart", async () => {
  const s = newSim(), waits = [];
  await (await open(s)).put('k', 'old');
  const attempt = async (status, reason, times) => {
    waits.length = 0;
    const db = await open(s), broken = make(s, { fetch: refuseWrites(s, status, reason, times), onWait: ms => waits.push(ms) });
    await broken.connect('passphrase');
    const result = await broken.put('k', 'new').then(() => 'saved', e => e);
    assert.equal(await db.get('k'), result === 'saved' ? 'new' : 'old', reason);
    if (result === 'saved') await db.put('k', 'old');
    return result;
  };
  for (const [status, reason] of [[403, 'rateLimitExceeded'], [403, 'userRateLimitExceeded'], [429, 'rateLimitExceeded']]) {
    assert.equal(await attempt(status, reason, 1), 'saved');
    assert.deepEqual(waits, [60_000]);
    assert.equal((await attempt(status, reason)).code, 'limit');
    assert.equal(waits.length, 2);
  }
  const expected = { quotaExceeded: ['limit', /no quota left/], dailyLimitExceeded: ['limit', /no quota left/], insufficientPermissions: ['auth', /permission/], accessNotConfigured: ['calendar', /Because accessNotConfigured/] };
  for (const [reason, [code, message]] of Object.entries(expected)) {
    const e = await attempt(403, reason);
    assert.equal(e.code, code, reason); assert.match(e.message, message);
    assert.deepEqual(waits, [], `${reason} is not retried`);
  }
  assert.equal((await attempt(401, 'authError')).code, 'auth');
  s.scopes = s.scopes.slice(0, 1); // the user unticked the calendar list
  await assert.rejects(make(s).connect('passphrase'), { code: 'auth', message: /permission/ });
});

test('creation limits stop a save before anything is written', async () => {
  const s = newSim(), usage = inMemory(), db = await open(s, { usage });
  await db.put('k', 1);
  const day = new Date(s.clock.now()).toISOString().slice(0, 10), kept = usage.get();
  assert.deepEqual(kept.made, { day, calendars: 2, events: 20 + 44 });
  assert.equal(kept.day, day); assert.equal(kept.bytes, 15, 'the byte count is undisturbed');
  const refused = async message => {
    const before = writes(s);
    await assert.rejects(db.put('k', 2), { code: 'limit', message });
    assert.equal(writes(s), before);
  };
  usage.set({ ...kept, made: { day, calendars: LIMITS.calendarsPerDay, events: 0 } });
  await refused(/30 a day/);
  usage.set({ ...kept, made: { day, calendars: 0, events: LIMITS.eventsPerDay - 10 } });
  await refused(/meetings a day/);
  s.clock.advance(DAY); // a new day starts from zero
  await db.put('k', 2);
  assert.equal(usage.get().made.calendars, 1);
  while (s.state.calendars.length <= LIMITS.calendars) s.state.calendars.push({ id: `c${s.state.calendars.length}`, summary: 'Mine', timeZone: 'UTC', version: 1, events: [] });
  await refused(/at most 100 calendars/);
  s.state.calendars.pop();
  await db.put('k', 3);
  assert.equal(await db.get('k'), 3);
});

// Answers each list request with the calendars as they were `lag` milliseconds earlier.
async function lagging(s, lag) {
  const list = async () => (await s.fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList?showHidden=true', { headers: { Authorization: `Bearer ${s.token}` } })).json();
  const seen = [{ at: 0, data: await list() }];
  return async (url, options) => {
    const r = await s.fetch(url, options);
    seen.push({ at: s.clock.now(), data: await list() });
    return r.ok && String(url).includes('/calendarList') ? Response.json(seen.findLast(x => x.at <= s.clock.now() - lag).data) : r;
  };
}

test('a calendar list that is slow to show a save gives the right value or an error', async () => {
  for (const lag of [1000, 20_000, 50_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    const slow = await open(s, { fetch: await lagging(s, lag) }), result = await slow.put('k', 'new').then(() => 'saved', e => e.message);
    if (lag < 30_000) assert.equal(result, 'saved'); else assert.match(result, /does not show the save yet/);
    s.clock.advance(60_000);
    assert.equal(await (await open(s)).get('k'), 'new', String(lag));
  }
});

test('a slow calendar list does not upset set-up', async () => {
  for (const lag of [500, 5000, 20_000]) {
    const s = newSim(), db = await open(s, { fetch: await lagging(s, lag) });
    await db.put('k', 'v');
    s.clock.advance(60_000);
    assert.equal(await (await open(s)).get('k'), 'v');
    assert.equal(s.state.calendars.filter(c => /cover/.test(c.summary)).length, 1);
  }
});

test("the database is found even if the primary calendar's id is not the user's address", async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'v');
  const b = await open(s, { fetch: rewriteList(s, c => { if (c.primary) c.id = 'other@example.com'; }) });
  assert.equal(await b.get('k'), 'v');
  assert.equal(s.state.calendars.filter(c => /cover/.test(c.summary)).length, 1);
});

const lunch = (more = {}) => ({ id: '6v3h0lunch', summary: 'Lunch with Mum', start: { at: Date.UTC(2027, 0, 3, 12) }, end: { at: Date.UTC(2027, 0, 3, 13) }, created: 0, updated: 0, ...more });

test("a calendar holding the user's own meeting is never deleted", async () => {
  const s = newSim(), db = await open(s);
  await db.put('other', 1); await db.put('k', 'old'); // 'k' last, so that erase would reach 'other' first
  const c = s.state.calendars.at(-1), own = lunch(), refused = { code: 'calendar', message: new RegExp(`"${c.summary}".*"Lunch with Mum"`) };
  c.events.push(own);
  const deletes = () => s.log.filter(r => r.method === 'DELETE').length, before = deletes();
  await assert.rejects(db.delete('k'), refused);
  await assert.rejects(db.forget(c.summary.slice(5, 29)), refused);
  await assert.rejects(db.erase(), refused);
  assert.equal(deletes(), before, 'erase deletes nothing at all if it has to refuse');
  assert.equal(await db.get('other'), 1);
  // A save still works, keeps the calendar, and says so.
  assert.match((await db.put('k', 'new')).warning, refused.message);
  assert.equal(await db.get('k'), 'new');
  assert.ok(s.state.calendars.includes(c) && c.events.includes(own));
  // Once the user has moved it away, everything can go.
  c.events.pop();
  assert.equal(await db.delete('k'), true);
  await db.erase();
  assert.equal(s.state.calendars.filter(c => c.app).length, 0);
});

test("the user's meeting is found on any page, and a copy of a WWDB meeting counts as the user's", async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'x'.repeat(100));
  const c = record(s), clean = [...c.events];
  const { id, ...meeting } = clean[5];
  assert.match(id, /^[a-v0-9]{5,1024}$/, 'an id Google accepts');
  assert.equal(new Set(clean.map(e => e.id)).size, clean.length);
  const own = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => lunch({ id: `${x}6v3h0lunch` }));
  for (const e of [...own, { ...meeting, id: '4q7copy0ofours' }, lunch({ summary: undefined }), { ...meeting, id: `${id}_20270106` }]) {
    c.events = [...clean, e];
    await assert.rejects(db.delete('k'), { code: 'calendar', message: /did not make/ }, e.id);
  }
  c.events = clean;
  assert.equal(await db.delete('k'), true);
});

test('a record that is only damaged can still be deleted, with one extra request', async () => {
  const s = newSim(), db = await open(s), hurts = [
    c => c.events.pop(), c => { c.events = []; }, c => { c.events[3].start.at += 7 * DAY; c.events[3].end.at += 7 * DAY; },
    c => { c.events[3].summary = 'Renamed'; }, c => { c.events[3].start.date = c.events[3].end.date = '2027-01-04'; },
  ];
  for (const hurt of hurts) {
    await db.put('k', 'v');
    hurt(record(s));
    const from = s.log.length;
    assert.equal(await db.delete('k'), true, String(hurt));
    const sent = s.log.slice(from).map(r => `${r.method} ${r.path.split('/').at(-1)}`);
    assert.deepEqual([sent[0], sent[1], sent.at(-1).slice(0, 6)], ['GET calendarList', 'GET events', 'DELETE']);
    assert.ok(sent.length <= 4, sent.join()); // the simulator splits the meetings over two pages
    assert.equal(record(s), undefined);
  }
});

test('a record another window deletes at the same moment counts as deleted', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'v');
  const b = await open(s), gone = async (url, options) => {
    if (on && String(url).includes('/events?')) { on = false; await b.delete('k'); }
    return s.fetch(url, options);
  };
  let on = false;
  const db = await open(s, { fetch: gone });
  on = true;
  assert.equal(await db.delete('k'), true);
  assert.equal(await db.get('k'), undefined);
});
