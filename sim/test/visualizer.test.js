// Tests for the Visualizer simulator itself, against the facts in docs/apis/visualizer.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { visualizerSim } from '../visualizer.js';
import { virtualClock } from '../kit.js';

const BASE = 'https://visualizer.coffee/api/', MINUTE = 60_000, DAY = 86_400_000;

function setup() {
  const clock = virtualClock(), sim = visualizerSim({ clock });
  const call = async (method, path, body, headers = {}) => {
    const response = await sim.fetch(BASE + path, {
      method, body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${sim.token}`, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
  };
  let n = 0;
  const file = (title = 'Shot', more = {}) => ({ timestamp: Math.floor(clock.now() / 1000), profile_title: title, elapsed: [0, 0.25, 0.5], pressure: [6, 6.37, 8.55], flow: [1, 2.5, ++n], ...more });
  const upload = (...args) => call('POST', 'shots/upload', file(...args));
  const titles = async (query = 'full=1&items=100') => (await call('GET', `shots?${query}`)).data.data.map(s => s.profile_title);
  const rest = () => clock.advance(10 * MINUTE); // past the short limits
  return { sim, clock, call, file, upload, titles, rest };
}

test('a shot can be uploaded, renamed in one request, read back unchanged and deleted', async () => {
  const { sim, call, upload } = setup();
  const made = await upload('WWDB writing');
  assert.equal(made.status, 200); assert.deepEqual(Object.keys(made.data), ['id']);
  const { id } = made.data;
  const renamed = await call('PATCH', `shots/${id}?essentials=1`, { shot: { profile_title: 'WWDB done' } });
  assert.equal(renamed.data.profile_title, 'WWDB done'); assert.ok(!('data' in renamed.data));
  const { data } = await call('GET', `shots/${id}`);
  assert.deepEqual(data.timeframe, [0, 0.25, 0.5]);
  assert.deepEqual(data.data, { espresso_pressure: [6, 6.37, 8.55], espresso_flow: [1, 2.5, 1] });
  assert.equal(data.profile_title, 'WWDB done'); assert.equal(data.duration, 0.5);
  assert.deepEqual(sim.view().at(-1), { id, name: 'WWDB done', kind: 'shot', items: ['0.00 s, 6 bar, 1 ml/s', '0.25 s, 6.37 bar, 2.5 ml/s', '0.50 s, 8.55 bar, 1 ml/s'] });
  assert.deepEqual((await call('DELETE', `shots/${id}`)).data, { success: true });
  for (const [method, body] of [['GET'], ['DELETE'], ['PATCH', { shot: { profile_title: 'x' } }]]) assert.equal((await call(method, `shots/${id}`, body)).status, 404);
});

test('the same curves are the same shot, whatever its name and time, and keep the old upload date', async () => {
  const { sim, clock, call, file } = setup();
  const one = file('First'), { id } = (await call('POST', 'shots/upload', one)).data, { created } = sim.state.shots.at(-1);
  clock.advance(DAY);
  const again = await call('POST', 'shots/upload', { ...one, profile_title: 'Second', timestamp: one.timestamp + 5, elapsed: [0, 1, 2] });
  assert.equal(again.data.id, id);
  const shot = sim.state.shots.find(s => s.id === id);
  assert.deepEqual([shot.title, shot.start, shot.created], ['Second', (one.timestamp + 5) * 1000, created]);
  // Any other curve sets them apart, and an equal start time does not join them.
  assert.notEqual((await call('POST', 'shots/upload', { ...one, temperature_mix: [93, 93, 93] })).data.id, id);
});

test('files that are not flat JSON shots are refused', async () => {
  const { call, file, rest } = setup();
  const { pressure, ...noPressure } = file();
  for (const bad of [{ ...file(), samples: [] }, { ...file(), mill: {} }, noPressure, { ...file(), elapsed: [] }, { ...file(), elapsed: '0' }]) {
    const { status, data } = await call('POST', 'shots/upload', bad);
    assert.equal(status, 422); assert.match(data.error, /^Could not save the provided file/);
  }
  rest();
  assert.equal((await call('POST', 'shots/upload', file(), { 'Content-Type': 'text/plain' })).status, 422);
  assert.equal((await call('POST', 'shots/upload')).status, 422);
});

test('a dead token gets strangers’ shots when it reads, and 401 everywhere else', async () => {
  const { sim, call, upload } = setup();
  const { id } = (await upload('Mine')).data;
  const asStranger = async () => {
    const list = await call('GET', 'shots?full=1');
    assert.equal(list.status, 200); assert.equal(list.data.user_id, null); assert.equal(list.data.paging.count, null);
    assert.ok(list.data.data.length > 0 && list.data.data.every(s => !('profile_title' in s) && s.id !== id));
    const one = await call('GET', `shots/${id}`);
    assert.equal(one.status, 200); assert.equal(one.data.profile_title, 'Mine'); assert.ok(!('data' in one.data) && !('timeframe' in one.data));
  };
  sim.revoked = true;
  await asStranger();
  for (const [method, path, body] of [['GET', 'me'], ['POST', 'shots/upload', {}], ['PATCH', `shots/${id}`, {}]]) {
    const { status, data } = await call(method, path, body);
    assert.deepEqual([status, data], [401, null], path);
  }
  sim.revoked = false; sim.scopes = ['write']; sim.clock.advance(DAY);
  await asStranger();
  assert.deepEqual([(await call('GET', 'me')).status, (await call('GET', 'me')).data], [403, null]);
});

test('scopes do not include each other, and other people’s shots are out of reach', async () => {
  const { sim, call, upload } = setup();
  sim.scopes = ['read', 'upload'];
  const made = await upload();
  assert.equal(made.status, 200);
  for (const method of ['PATCH', 'DELETE']) assert.deepEqual([(await call(method, `shots/${made.data.id}`, method === 'PATCH' ? {} : undefined)).status], [403]);
  sim.scopes = ['read'];
  assert.equal((await upload()).status, 403);
  sim.scopes = ['read', 'write'];
  const theirs = sim.state.shots.find(s => s.user !== sim.state.me.id);
  const refused = await call('DELETE', `shots/${theirs.id}`);
  assert.equal(refused.status, 403); assert.ok(refused.data.error);
  assert.equal((await call('GET', `shots/${theirs.id}`)).status, 200); // but anyone may look
});

test('the list is newest first, in pages, and a page past the end repeats the last one', async () => {
  const { sim, call, titles, rest } = setup(), { me, shots } = sim.state;
  for (let i = 0; i < 12; i++) shots.push({ ...shots[0], id: `x${i}`, title: `Extra ${i}`, start: shots[0].start + (i + 1) * 1000, sha: `x${i}` });
  const page = async query => (await call('GET', `shots?${query}`)).data;
  const first = await page('full=1');
  assert.deepEqual(first.paging, { count: 15, page: 1, limit: 10, pages: 2 }); assert.equal(first.user_id, me.id);
  assert.equal(first.data[0].profile_title, 'Extra 11'); assert.ok(!('data' in first.data[0]) && !('user_name' in first.data[0]));
  const last = await page('full=1&page=2');
  assert.equal(last.data.length, 5); assert.deepEqual((await page('full=1&page=9')).data, last.data);
  assert.equal((await page('items=1000')).paging.limit, 100);
  assert.deepEqual(Object.keys((await page('items=1')).data[0]), ['clock', 'id', 'updated_at']); // no names without `full`
  assert.deepEqual(await titles('full=1&profile_title=wwdb'), ['my WWDB story']);
  // Shots with the same start time have no fixed order.
  rest();
  for (const s of shots) s.start = 0;
  const orders = new Set();
  for (let i = 0; i < 5; i++) orders.add((await titles()).join());
  assert.ok(orders.size > 1);
});

test('a free account stops listing a shot after a month, but its address still works', async () => {
  const { sim, clock, call, upload, titles } = setup();
  const { id } = (await upload('Old', { timestamp: 4_000_000_000 })).data; // the upload date counts, not the start time
  clock.advance(27 * DAY);
  assert.deepEqual(await titles(), ['Old']);
  clock.advance(2 * DAY);
  assert.deepEqual(await titles(), []); assert.ok(!sim.view().some(s => s.id === id));
  assert.equal((await call('GET', `shots/${id}`)).data.data.espresso_flow.length, 3);
  sim.state.me.premium = true;
  assert.ok((await titles()).includes('Old'));
});

test('the eleventh new shot in 24 hours is refused with 422, while a known one is still updated', async () => {
  const { sim, clock, call, file, upload, rest } = setup(), known = file('Known');
  await call('POST', 'shots/upload', known);
  for (let i = 0; i < 9; i++) assert.equal((await upload()).status, 200);
  rest();
  const refused = await upload();
  assert.equal(refused.status, 422); assert.match(refused.data.error, /daily limit of 10 shots/);
  assert.equal((await call('POST', 'shots/upload', known)).status, 200);
  await call('DELETE', `shots/${sim.state.shots.at(-1).id}`);
  assert.equal((await upload()).status, 422); // ASSUMED: deleting gives nothing back
  clock.advance(DAY);
  assert.equal((await upload()).status, 200);
});

test('requests are limited by the minute, by ten minutes and by the day', async () => {
  const { sim, clock, call } = setup(), me = () => call('GET', 'me');
  clock.advance(DAY / 2); // midnight, when every window starts
  for (let i = 0; i < 10; i++) assert.equal((await me()).status, 200);
  const slow = await me();
  assert.equal(slow.status, 429); assert.equal(Number(slow.headers.get('Retry-After')), slow.data.retry_after);
  assert.ok(slow.data.retry_after > 50 && slow.data.retry_after <= 60);
  for (let i = 0; i < 3; i++) { clock.advance(MINUTE); for (let k = 0; k < 10; k++) await me(); }
  clock.advance(MINUTE);
  for (let k = 0; k < 9; k++) assert.equal((await me()).status, 200); // 50, counting the refused one
  const longer = await me();
  assert.equal(longer.status, 429); assert.ok(longer.data.retry_after > 60 && longer.data.retry_after <= 600);
  clock.advance(10 * MINUTE);
  let done = 49;
  while (done < 200) { clock.advance(MINUTE * 2); for (let k = 0; k < 8 && done < 200; k++) { assert.equal((await me()).status, 200); done++; } }
  clock.advance(10 * MINUTE);
  const day = await me();
  assert.equal(day.status, 429); assert.ok(day.data.retry_after > 3600);
  assert.equal((await call('DELETE', 'shots/00000000-0000-0000-0000-000000000000')).status, 404); // writes don't count towards the day
  sim.state.me.premium = true;
  assert.equal((await me()).status, 200);
});

test('a public profile shows its name, and hidden shot times are hidden from the owner too', async () => {
  const { sim, call } = setup();
  sim.state.me.public = true;
  let [shot] = (await call('GET', 'shots?full=1')).data.data;
  assert.equal(shot.user_name, 'Sam Sample'); assert.ok(shot.start_time);
  sim.state.me.public = false; sim.state.me.hideTimes = true;
  [shot] = (await call('GET', 'shots?full=1')).data.data;
  assert.ok(!('start_time' in shot) && !('user_name' in shot) && shot.updated_at);
});

test('a PATCH without Accept, without a shot or for another field is refused', async () => {
  const { call, upload } = setup(), { id } = (await upload()).data, path = `shots/${id}`;
  assert.equal((await call('PATCH', path, { shot: { profile_title: 'x' } }, { Accept: 'text/html' })).status, 422);
  assert.equal((await call('PATCH', path, { profile_title: 'x' })).status, 400);
  assert.equal((await call('PATCH', path, { shot: { start_time: 1 } })).status, 400);
});

test('damage by hand changes one shot, and the state survives JSON', async () => {
  const { sim, upload } = setup(), { id } = (await upload('Hurt', { flow: [1, 2, 3] })).data, clean = JSON.stringify(sim.state);
  for (const [kind, pressure, flow] of [['move', [6.37, 6, 8.55], [2, 1, 3]], ['remove', [6, 8.55], [1, 3]], ['edit', [6, 6.38, 8.55], [1, 2, 3]]]) {
    sim.state = JSON.parse(clean);
    assert.equal(sim.tamper(kind, id), true);
    const { data, timeframe } = sim.state.shots.at(-1);
    assert.deepEqual([data.espresso_pressure, data.espresso_flow, timeframe.length], [pressure, flow, pressure.length], kind);
  }
  assert.equal(sim.tamper('edit', 'nope'), false);
});

test('injected errors look like Visualizer’s own', async () => {
  const { sim, call } = setup();
  sim.fail(429, 503, 401);
  const slow = await call('GET', 'me');
  assert.equal(slow.headers.get('Retry-After'), '30'); assert.equal(slow.data.retry_after, 30);
  assert.match((await call('GET', 'me')).data.error, /storage/);
  assert.equal((await call('GET', 'me')).data, null);
  assert.equal((await call('GET', 'nothing-here')).status, 404);
});
