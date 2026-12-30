// Tests for the Google Calendar simulator itself, against the facts in docs/apis/calendar.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarSim } from '../calendar.js';
import { virtualClock } from '../kit.js';
import { encode, decode } from '../../src/codecs/calendar.js';

const BASE = 'https://www.googleapis.com/calendar/v3/';
const SCOPE = 'https://www.googleapis.com/auth/calendar';

function setup(options = {}) {
  const clock = virtualClock(), sim = calendarSim({ clock, ...options });
  const call = async (method, path, body, headers = {}) => {
    const response = await sim.fetch(BASE + path, {
      method, headers: { Authorization: `Bearer ${sim.token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
  };
  const create = async (summary = 'Work', more = {}) => (await call('POST', 'calendars', { summary, ...more })).data.id;
  const add = (id, start, more = {}, query = '') => call('POST', `calendars/${encodeURIComponent(id)}/events${query}`, {
    summary: 'Pre-meeting', start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + 300_000).toISOString() },
    reminders: { useDefault: false }, transparency: 'transparent', ...more,
  });
  const events = async (id, params = {}) => {
    const items = [], sizes = [];
    let pageToken;
    do {
      const { status, data } = await call('GET', `calendars/${encodeURIComponent(id)}/events?${new URLSearchParams({ ...params, ...(pageToken && { pageToken }) })}`);
      assert.equal(status, 200);
      items.push(...data.items); sizes.push(data.items.length);
      pageToken = data.nextPageToken;
    } while (pageToken);
    return { items, sizes };
  };
  const refused = (result, status, reason) => {
    assert.equal(result.status, status);
    assert.equal(result.data.error.code, status);
    assert.equal(result.data.error.errors[0].reason, reason);
    assert.ok(result.data.error.message && result.data.error.errors[0].message && result.data.error.errors[0].domain);
  };
  return { sim, clock, call, create, add, events, refused };
}

test('a record can be saved, renamed, read back and deleted', async () => {
  const { sim, call, create, add, events } = setup();
  const bytes = Uint8Array.of(255, 0, 7, 128, 7), id = await create('WWDB writing');
  for (const start of encode(bytes, '2030-01-01')) assert.equal((await add(id, start)).status, 200);
  assert.equal((await call('PATCH', `calendars/${id}`, { summary: 'WWDB done' })).data.summary, 'WWDB done');
  const { items } = await events(id, { timeZone: 'UTC' });
  assert.deepEqual(decode(items.map(e => e.start.dateTime), '2030-01-01'), bytes);
  assert.deepEqual(sim.view(), [{ id, name: 'WWDB done', kind: 'calendar', items: [
    '2030-01-01 21:15 Pre-meeting', '2030-01-02 00:00 Pre-meeting', '2030-01-03 00:35 Pre-meeting', '2030-01-04 10:40 Pre-meeting', '2030-01-05 00:35 Pre-meeting'] }]);
  assert.deepEqual(await call('DELETE', `calendars/${id}`), { status: 204, data: null });
  assert.deepEqual(sim.view(), []);
  assert.equal((await call('GET', `calendars/${id}/events`)).status, 404);
});

test('only a valid token is accepted, and not after it is revoked', async () => {
  const { sim, call, refused } = setup();
  refused(await call('GET', 'users/me/calendarList', undefined, { Authorization: 'Bearer wrong' }), 401, 'authError');
  sim.revoked = true;
  refused(await call('GET', 'users/me/calendarList'), 401, 'authError');
});

test('each method needs a scope the documentation lists for it', async () => {
  const { sim, call, create, add, refused } = setup();
  const id = await create();
  sim.scopes = [`${SCOPE}.app.created`];
  refused(await call('GET', 'users/me/calendarList'), 403, 'insufficientPermissions');
  assert.equal((await add(id, '2030-01-01T00:00:00Z')).status, 200);
  sim.scopes = [`${SCOPE}.calendarlist.readonly`];
  assert.equal((await call('GET', 'users/me/calendarList')).status, 200);
  refused(await call('POST', 'calendars', { summary: 'x' }), 403, 'insufficientPermissions');
  refused(await add(id, '2030-01-02T00:00:00Z'), 403, 'insufficientPermissions');
  refused(await call('GET', `calendars/${id}/events`), 403, 'insufficientPermissions');
  refused(await call('DELETE', `calendars/${id}`), 403, 'insufficientPermissions');
});

test("the user's own calendars are listed but cannot be read or changed", async () => {
  const { sim, call, add, refused } = setup();
  sim.state.calendars.push({ id: 'family@group.calendar.google.com', summary: 'WWDB writing', timeZone: 'UTC', version: 1, events: [] });
  const before = JSON.stringify(sim.state);
  assert.equal((await call('GET', 'users/me/calendarList')).data.items.length, 2);
  for (const id of ['primary', 'user@example.com', 'family@group.calendar.google.com']) {
    refused(await add(id, '2030-01-01T00:00:00Z'), 404, 'notFound');
    refused(await call('GET', `calendars/${id}/events`), 404, 'notFound');
    refused(await call('PATCH', `calendars/${id}`, { summary: 'x' }), 404, 'notFound');
    refused(await call('DELETE', `calendars/${id}`), 404, 'notFound');
  }
  sim.scopes = [SCOPE];
  refused(await call('DELETE', 'calendars/primary'), 403, 'forbidden');
  assert.equal(JSON.stringify(sim.state), before);
});

test('times come back in the requested zone, or the zone of the calendar, never as the same text', async () => {
  const { create, add, events } = setup();
  const sent = '2030-07-01T21:15:00.000Z', id = await create('Work', { timeZone: 'America/New_York' });
  assert.equal((await add(id, sent)).data.start.dateTime, '2030-07-01T17:15:00-04:00');
  const read = async params => (await events(id, params)).items[0].start.dateTime;
  assert.equal(await read(), '2030-07-01T17:15:00-04:00');
  assert.equal(await read({ timeZone: 'Asia/Kolkata' }), '2030-07-02T02:45:00+05:30');
  assert.equal(await read({ timeZone: 'UTC' }), '2030-07-01T21:15:00Z');
  for (const zone of ['America/New_York', 'Asia/Kolkata', 'UTC']) assert.equal(Date.parse(await read({ timeZone: zone })), Date.parse(sent));
});

test('a time needs an offset or a time zone', async () => {
  const { create, add, refused } = setup();
  const id = await create(), at = (dateTime, timeZone) => ({ dateTime, timeZone });
  refused(await add(id, '2030-01-01T00:00:00Z', { start: at('2030-01-01T10:00:00') }), 400, 'required');
  const local = await add(id, '2030-01-01T00:00:00Z', { start: at('2030-07-01T10:00:00', 'Europe/Zurich'), end: at('2030-07-01T08:30:00+0000') });
  assert.equal(Date.parse(local.data.start.dateTime), Date.UTC(2030, 6, 1, 8));
  assert.equal(local.data.start.timeZone, 'Europe/Zurich');
  for (const bad of ['2030-01-01', '2030-01-01T10:00Z', 'soon', '2030-13-01T10:00:00Z']) refused(await add(id, '2030-01-01T00:00:00Z', { start: at(bad) }), 400, 'invalid');
});

test('events come in a stable order that is not chronological, unless asked', async () => {
  const { create, add, events } = setup();
  const id = await create();
  for (let n = 1; n <= 12; n++) {
    await add(id, `2030-01-${String(n).padStart(2, '0')}T00:00:00Z`);
    if (n === 1) continue;
    const starts = (await events(id)).items.map(e => Date.parse(e.start.dateTime));
    assert.equal(starts.length, n);
    assert.notDeepEqual(starts, [...starts].sort((a, b) => a - b));
    assert.deepEqual((await events(id)).items.map(e => Date.parse(e.start.dateTime)), starts);
  }
  const sorted = (await events(id, { orderBy: 'startTime', singleEvents: 'true' })).items.map(e => Date.parse(e.start.dateTime));
  assert.deepEqual(sorted, [...sorted].sort((a, b) => a - b));
});

test('events arrive in pages that may be short or empty', async () => {
  const { create, add, events, call, refused } = setup();
  const id = await create();
  for (let n = 0; n < 9; n++) await add(id, new Date(Date.UTC(2030, 0, 1 + n)).toISOString());
  for (const params of [{}, { maxResults: '2500' }, { maxResults: '9999' }]) assert.deepEqual((await events(id, params)).sizes, [5, 4]);
  const small = await events(id, { maxResults: '4' });
  assert.deepEqual(small.sizes, [4, 0, 4, 1]);
  assert.equal(new Set(small.items.map(e => e.id)).size, 9);
  const { nextPageToken, nextSyncToken } = (await call('GET', `calendars/${id}/events?maxResults=4`)).data;
  assert.equal(nextSyncToken, undefined);
  refused(await call('GET', `calendars/${id}/events?maxResults=5&pageToken=${nextPageToken}`), 400, 'invalid');
  refused(await call('GET', `calendars/${id}/events?pageToken=rubbish`), 400, 'invalid');
});

test('events are capped at 250 a page by default and 2500 at most', async () => {
  const { sim, create, events } = setup();
  const id = await create(), at = n => Date.UTC(2030, 0, 1 + n);
  sim.state.calendars[1].events = Array.from({ length: 6000 }, (_, n) => ({ id: `event${n}`, summary: 'x', start: { at: at(n) }, end: { at: at(n) + 300_000 }, created: 0, updated: 0 }));
  assert.equal(Math.max(...(await events(id)).sizes), 250);
  const { items, sizes } = await events(id, { maxResults: '9999' });
  assert.equal(Math.max(...sizes), 2500);
  assert.equal(new Set(items.map(e => e.id)).size, 6000);
});

test('the calendar list has 100 a page by default, 250 at most, and leaves out hidden ones', async () => {
  const { sim, call, create, refused } = setup();
  const id = await create();
  const listed = async query => (await call('GET', `users/me/calendarList?${query}`)).data;
  sim.state.calendars[1].hidden = true;
  assert.deepEqual((await listed('')).items.map(c => c.primary), [true]);
  assert.deepEqual((await listed('showHidden=true')).items.map(c => c.id), ['user@example.com', id]);
  for (let n = 0; n < 300; n++) sim.state.calendars.push({ id: `c${n}`, summary: 'x', timeZone: 'UTC', version: 1, events: [] });
  assert.equal((await listed('')).items.length, 100);
  const first = await listed('maxResults=1000');
  assert.equal(first.items.length, 250);
  const second = await listed(`maxResults=1000&pageToken=${first.nextPageToken}`);
  assert.equal(second.items.length, 51);
  assert.equal(second.nextPageToken, undefined);
  refused(await call('GET', 'users/me/calendarList?maxResults=0'), 400, 'invalid');
});

test('ids chosen by the client follow the rules and cannot be reused', async () => {
  const { create, add, refused } = setup();
  const id = await create(), start = '2030-01-01T00:00:00Z';
  assert.equal((await add(id, start, { id: 'abcv0129' })).data.id, 'abcv0129');
  refused(await add(id, start, { id: 'abcv0129' }), 409, 'duplicate');
  for (const bad of ['abcd', 'wxyz1', 'ABCDE', 'a-b-c-d']) refused(await add(id, start, { id: bad }), 400, 'invalid');
  assert.match((await add(id, start)).data.id, /^[a-v0-9]{5,}$/);
});

test('reminders and invitations that would disturb someone are recorded', async () => {
  const { sim, create, add, refused } = setup();
  const id = await create(), start = '2030-01-01T00:00:00Z', attendees = [{ email: 'friend@example.com' }];
  await add(id, start);
  await add(id, start, { attendees }, '?sendUpdates=none');
  assert.deepEqual(sim.state.alerts, []);
  await add(id, start, { reminders: undefined, id: 'aaaaa' });
  await add(id, start, { reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 5 }] }, id: 'bbbbb' });
  await add(id, start, { attendees, id: 'ccccc' });
  assert.deepEqual(sim.state.alerts, ['reminder: aaaaa', 'reminder: bbbbb', 'invitation: ccccc']);
  refused(await add(id, start, { reminders: { useDefault: true, overrides: [{ method: 'popup', minutes: 5 }] } }), 400, 'invalid');
});

test('wrong calls fail loudly', async () => {
  const { sim, call, create, add, refused } = setup();
  const id = await create(), start = '2030-01-01T00:00:00Z', time = { dateTime: start };
  refused(await call('POST', 'calendars', { description: 'x' }), 400, 'required');
  refused(await call('POST', 'calendars', { summary: 'x', timeZone: 'Mars/Base' }), 400, 'invalid');
  refused(await call('POST', 'calendars', { summary: 'x', title: 'x' }), 400, 'invalid');
  refused(await call('POST', 'calendars', { summary: 'x' }, { 'Content-Type': 'text/plain' }), 400, 'invalid');
  refused(await call('POST', `calendars/${id}/events`, { start: time }), 400, 'required');
  refused(await call('POST', `calendars/${id}/events`, { end: time }), 400, 'required');
  refused(await add(id, start, { end: { dateTime: '2029-12-31T00:00:00Z' } }), 400, 'timeRangeEmpty');
  refused(await add(id, start, { end: { date: '2030-01-02' } }), 400, 'invalid');
  refused(await add(id, start, { transparency: 'free' }), 400, 'invalid');
  refused(await add(id, start, {}, '?sendUpdates=nobody'), 400, 'invalid');
  for (const query of ['orderBy=startTime', 'orderBy=start', 'maxResults=0', 'maxResults=ten', 'singleEvents=yes', 'timeZone=Mars', 'limit=5', 'timeMin=2030-01-01T00:00:00Z&timeMax=2029-01-01T00:00:00Z']) {
    assert.equal((await call('GET', `calendars/${id}/events?${query}`)).status, 400, query);
  }
  for (const [method, path] of [['GET', 'nothing'], ['PUT', 'calendars'], ['GET', `calendars/${id}/event`], ['GET', 'calendars/none/events']]) refused(await call(method, path), 404, 'notFound');
  assert.equal(sim.state.calendars[1].events.length, 0);
});

test('fields returns only the parts asked for', async () => {
  const { create, add, call, refused } = setup();
  const id = await create();
  await add(id, '2030-01-01T00:00:00Z', { id: 'aaaaa' }); await add(id, '2030-01-02T00:00:00Z', { id: 'bbbbb' });
  const { data } = await call('GET', `calendars/${id}/events?timeZone=UTC&fields=nextPageToken,items(id,start/dateTime)`);
  assert.deepEqual(Object.keys(data).sort(), ['items', 'nextPageToken']);
  assert.deepEqual(Object.keys(data.items[0]), ['id', 'start']);
  assert.deepEqual(Object.keys((await call('GET', `calendars/${id}/events?fields=items/id,items/end`)).data.items[0]), ['id', 'end']);
  refused(await call('GET', `calendars/${id}/events?fields=items(id`), 400, 'invalid');
});

test('600 requests a minute are allowed, a patch counts as three, and refusals vary', async () => {
  const { sim, clock, call, create } = setup();
  const quiet = clock.sleep; clock.sleep = async () => {};
  const id = await create();
  await call('PATCH', `calendars/${id}`, { summary: 'y' });
  for (let n = 4; n < 600; n++) assert.equal((await call('GET', 'users/me/calendarList')).status, 200);
  const seen = [];
  for (let n = 0; n < 3; n++) { const { status, data } = await call('GET', 'users/me/calendarList'); seen.push(`${status} ${data.error.errors[0].reason}`); }
  assert.deepEqual(seen.sort(), ['403 rateLimitExceeded', '403 userRateLimitExceeded', '429 rateLimitExceeded']);
  clock.sleep = quiet; clock.advance(60_000);
  assert.equal((await call('GET', 'users/me/calendarList')).status, 200);
  assert.equal(sim.log.at(-1).status, 200);
});

test('60 calendars in a short period are allowed, even when they are deleted again', async () => {
  const { clock, call, create, refused } = setup();
  for (let n = 0; n < 60; n++) await call('DELETE', `calendars/${await create()}`);
  refused(await call('POST', 'calendars', { summary: 'x' }), 403, 'quotaExceeded');
  clock.advance(6 * 3_600_000);
  assert.equal((await call('POST', 'calendars', { summary: 'x' })).status, 200);
});

test('the limit on new events is enforced', async () => {
  const { create, add, refused } = setup({ limits: { events: 3 } });
  const id = await create();
  for (let n = 1; n <= 3; n++) assert.equal((await add(id, `2030-01-0${n}T00:00:00Z`)).status, 200);
  refused(await add(id, '2030-01-04T00:00:00Z'), 403, 'quotaExceeded');
});

test('tampering changes one meeting and nothing of the user', async () => {
  const { sim, create, add } = setup();
  const id = await create();
  for (const start of encode(Uint8Array.of(10, 20, 30), '2030-01-01')) await add(id, start);
  const items = () => sim.view()[0].items, own = JSON.stringify(sim.state.calendars[0]);
  assert.ok(sim.tamper('move', id));
  assert.equal(items()[1], '2030-01-02 01:45 Pre-meeting');
  assert.ok(sim.tamper('edit', id));
  assert.deepEqual(items().map(i => i.slice(0, 10)), ['2030-01-01', '2030-01-03', '2030-01-03']);
  assert.ok(sim.tamper('remove', id));
  assert.equal(items().length, 2);
  assert.equal(sim.tamper('remove', 'user@example.com'), false);
  assert.equal(sim.tamper('burn', id), false);
  assert.equal(JSON.stringify(sim.state.calendars[0]), own);
});

test('the state survives being saved as JSON, and new ids stay new', async () => {
  const first = setup(), id = await first.create();
  await first.add(id, '2030-01-01T21:15:00Z');
  const second = setup({ state: JSON.parse(JSON.stringify(first.sim.state)) });
  assert.deepEqual(second.sim.view(), first.sim.view());
  assert.equal((await second.events(id)).items.length, 1);
  assert.notEqual(await second.create(), id);
});

test('injected failures look like Google errors', async () => {
  const { sim, call, create, refused } = setup();
  sim.fail(403, 429, 500, 503, 401);
  for (const [status, reason] of [[403, 'userRateLimitExceeded'], [429, 'rateLimitExceeded'], [500, 'backendError'], [503, 'backendError'], [401, 'authError']]) refused(await call('GET', 'users/me/calendarList'), status, reason);
  sim.fail('drop after');
  await assert.rejects(create('Lost reply'), TypeError);
  assert.deepEqual(sim.view().map(c => c.name), ['Lost reply']);
});
