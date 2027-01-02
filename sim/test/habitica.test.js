// Tests for the Habitica simulator itself, against the facts in docs/apis/habitica.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { habiticaSim, CLIENT } from '../habitica.js';
import { virtualClock } from '../kit.js';

const API = 'https://habitica.com/api/v3', NOBODY = '5150dddd-0000-4000-8000-000000000001';
function setup(options = {}) {
  const clock = virtualClock(), sim = habiticaSim({ clock, perMinute: 1000, ...options });
  const call = async (method, path, body, headers = {}) => {
    const r = await sim.fetch(API + path, { method, headers: { 'x-api-user': sim.token.user, 'x-api-key': sim.token.key, 'x-client': CLIENT, ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, headers: r.headers, ...await r.json() };
  };
  const refused = (r, status, error, pattern = /./) => { assert.deepEqual([r.status, r.success, r.error], [status, false, error]); assert.match(JSON.stringify(r), pattern); };
  const rewards = async () => (await call('GET', '/tasks/user?type=rewards')).data;
  const tag = async name => (await call('POST', '/tags', { name })).data;
  return { sim, clock, call, refused, rewards, tag };
}
const reward = (text, value, ...tags) => ({ type: 'reward', text, value, tags });

test('a tag can be made, renamed and deleted, and its rewards stay behind without it', async () => {
  const { sim, call, rewards, tag, refused } = setup(), { id } = await tag('Treats');
  assert.equal((await call('POST', '/tasks/user', [reward('Nap', 5, id), reward('Cake', 2 ** 51 - 1, id)])).status, 201);
  assert.deepEqual((await call('PUT', `/tags/${id}`, { name: 'Big treats' })).data, { id, name: 'Big treats' });
  assert.deepEqual(sim.view().find(c => c.id === id), { id, name: 'Big treats', kind: 'tag', items: ['Cake: 2,251,799,813,685,247 gold', 'Nap: 5 gold'] });
  assert.equal((await call('DELETE', `/tags/${id}`)).status, 200);
  refused(await call('DELETE', `/tags/${id}`), 404, 'NotFound'); refused(await call('PUT', `/tags/${id}`, { name: 'x' }), 404, 'NotFound'); refused(await call('GET', `/tags/${id}`), 404, 'NotFound');
  assert.deepEqual((await rewards()).filter(t => ['Nap', 'Cake'].includes(t.text)).map(t => t.tags), [[], []]);
});

test('new rewards go on top, and the last one sent is the highest', async () => {
  const { call, rewards } = setup();
  const { data } = await call('POST', '/tasks/user', [reward('a', 1), reward('b', 2), reward('c', 3)]);
  assert.deepEqual(data.map(t => t.text), ['a', 'b', 'c'], 'the answer keeps the order they were sent in');
  assert.equal((await call('POST', '/tasks/user', reward('d', 4))).data.text, 'd', 'one reward comes back on its own, not in a list');
  assert.deepEqual((await rewards()).map(t => t.text), ['d', 'c', 'b', 'a', 'Ice cream', 'One nap']);
});

test('a bad reward refuses the whole batch, but trouble halfway leaves some', async () => {
  const { sim, call, rewards, refused } = setup(), before = await rewards();
  for (const bad of [reward('', 1), reward('x', -1), reward('x', '5'), reward('x', 1, 'not-a-uuid'), { text: 'x' }, { type: 'prize', text: 'x' }, { ...reward('x', 1), colour: 'red' }]) refused(await call('POST', '/tasks/user', [reward('fine', 1), bad]), 400, 'BadRequest');
  assert.deepEqual(await rewards(), before);
  sim.saveOnly = 2;
  refused(await call('POST', '/tasks/user', [reward('a', 1), reward('b', 2), reward('c', 3)]), 500, 'InternalServerError');
  assert.deepEqual((await rewards()).map(t => t.text).slice(0, 2), ['b', 'a']);
  assert.equal((await rewards()).length, before.length + 2);
});

test('prices are whole numbers, and a tag need not exist', async () => {
  const { call, rewards } = setup();
  await call('POST', '/tasks/user', [reward('x', 2.9, NOBODY)]);
  assert.deepEqual((({ value, tags }) => ({ value, tags }))((await rewards())[0]), { value: 2, tags: [NOBODY] });
  await call('POST', '/tasks/user', { type: 'habit', text: 'y', value: 7 });
  assert.equal((await call('GET', '/tasks/user')).data.find(t => t.text === 'y').value, 0, 'only rewards have a price');
});

test('tasks can be listed by type and deleted one at a time', async () => {
  const { call, refused } = setup(), all = (await call('GET', '/tasks/user?history=false')).data;
  assert.deepEqual(all.map(t => t.type), ['habit', 'daily', 'todo', 'reward', 'reward']);
  refused(await call('GET', '/tasks/user?type=reward'), 400, 'BadRequest', /Task type/);
  assert.equal((await call('DELETE', `/tasks/${all[3].id}`)).status, 200);
  refused(await call('DELETE', `/tasks/${all[3].id}`), 404, 'NotFound');
  assert.equal((await call('GET', '/tasks/user')).data.length, 4);
});

test('a login, a client name, a header and an address are checked', async () => {
  const { sim, call, refused } = setup();
  refused(await call('GET', '/tags', undefined, { 'x-api-key': NOBODY }), 401, 'invalid_credentials');
  refused(await call('GET', '/tags', undefined, { 'x-client': '' }), 400, 'BadRequest', /x-client/);
  refused(await call('GET', '/tags', undefined, { 'x-client': 'WWDB' }), 400, 'BadRequest', /x-client/);
  refused(await call('GET', '/tags', undefined, { 'x-api-key': '' }), 401, 'NotAuthorized');
  await assert.rejects(call('GET', '/tags', undefined, { 'x-other': '1' }), TypeError, 'a browser would not send this');
  refused(await call('GET', '/nothing'), 404, 'NotFound'); refused(await call('GET', '/tags/5'), 400, 'BadRequest');
  refused(await call('POST', '/tags', {}), 400, 'BadRequest'); refused(await call('POST', '/tags', { name: 'x', colour: 'red' }), 400, 'BadRequest', /colour/);
  refused(await call('POST', '/tags', { name: 'x' }, { 'Content-Type': 'text/plain' }), 400, 'BadRequest');
  sim.revoked = true;
  refused(await call('GET', '/tags'), 401, 'invalid_credentials');
  assert.equal((await call('GET', '/status')).status, 200);
});

test('30 requests a minute, with the time left in the answer', async () => {
  const clock = { ...virtualClock(), sleep: async () => {} }, { call, refused } = setup({ clock, perMinute: 30 });
  let r;
  for (let i = 0; i < 30; i++) { r = await call('GET', '/tags'); assert.equal(r.status, 200); assert.equal(r.headers.get('X-RateLimit-Remaining'), String(29 - i)); }
  clock.advance(18_500);
  r = await call('GET', '/tags');
  refused(r, 429, 'TooManyRequests');
  assert.equal(r.headers.get('Retry-After'), '41.5');
  assert.equal(Date.parse(r.headers.get('X-RateLimit-Reset')) % 1000, 0, 'only whole seconds');
  clock.advance(41_500);
  assert.equal((await call('GET', '/tags')).status, 200);
});

test('pieces can be damaged the way a person would', async () => {
  const { sim, call, tag } = setup(), { id } = await tag('Treats'), items = () => sim.view().find(c => c.id === id).items;
  assert.equal(sim.tamper('edit', id), false, 'nothing to damage yet');
  await call('POST', '/tasks/user', [reward('c', 3, id), reward('b', 2, id), reward('a', 1, id)]);
  assert.ok(sim.tamper('move', id)); assert.deepEqual(items(), ['a: 1 gold', 'c: 3 gold', 'b: 2 gold']);
  assert.ok(sim.tamper('edit', id)); assert.deepEqual(items(), ['a: 1 gold', 'c: 3 gold', 'b: 3 gold']);
  assert.ok(sim.tamper('remove', id)); assert.deepEqual(items(), ['a: 1 gold', 'c: 3 gold']);
});
