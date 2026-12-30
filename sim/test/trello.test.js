// Tests for the simulated Trello itself, not for any connector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trelloSim } from '../trello.js';
import { virtualClock } from '../kit.js';
import { encode, decode, cardName } from '../../src/codecs/deck.js';

const API = 'https://api.trello.com/1';
const HEADER = { Authorization: 'OAuth oauth_consumer_key="sim-key", oauth_token="sim-token"' };

function setup(options = {}) {
  const clock = virtualClock(), sim = trelloSim({ clock, ...options });
  const raw = (method, path, params = {}, headers = HEADER) => sim.fetch(`${API}${path}?${new URLSearchParams(params)}`, { method, headers });
  const call = async (...request) => {
    const response = await raw(...request);
    if (!response.ok) assert.fail(`${request[0]} ${request[1]}: ${response.status} ${await response.text()}`);
    return response.json();
  };
  const refuses = async (status, ...request) => assert.equal((await raw(...request)).status, status, request.slice(0, 3).map(x => JSON.stringify(x)).join(' '));
  const board = (params = {}) => call('POST', '/boards/', { name: "World's Worst Database", defaultLists: false, defaultLabels: false, ...params });
  const list = (idBoard, name = 'a list') => call('POST', '/lists', { name, idBoard, pos: 'bottom' });
  const card = (idList, name, pos = 'bottom') => call('POST', '/cards', { idList, name, pos });
  return { clock, sim, raw, call, refuses, board, list, card };
}

test('the token works in the header, the address and a JSON body, and nothing else does', async () => {
  const { sim, raw } = setup();
  const login = { key: 'sim-key', token: 'sim-token' };
  assert.equal((await raw('GET', '/members/me', {}, HEADER)).status, 200);
  assert.equal((await raw('GET', '/members/me', login, {})).status, 200);
  const body = JSON.stringify({ ...login, name: 'In the body' });
  assert.equal((await sim.fetch(`${API}/boards/`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })).status, 200);
  for (const [params, headers] of [[{}, {}], [{ key: 'sim-key' }, {}], [{ ...login, key: 'x' }, {}], [{ ...login, token: 'x' }, {}],
    [{}, { Authorization: 'Bearer sim-token' }], [{}, { Authorization: 'OAuth oauth_token="sim-token"' }]]) assert.equal((await raw('GET', '/members/me', params, headers)).status, 401);
  await assert.rejects(raw('GET', '/members/me', {}, { ...HEADER, 'X-Extra': '1' }), TypeError);
});

test('a revoked token gets the documented 401', async () => {
  const { sim, raw, call } = setup();
  assert.equal((await call('GET', '/tokens/sim-token')).permissions[0].write, true);
  await call('DELETE', '/tokens/sim-token/');
  assert.equal(sim.revoked, true);
  const response = await raw('GET', '/members/me/boards');
  assert.equal(response.status, 401);
  assert.equal(await response.text(), 'invalid token');
});

test('boards are private, found through the member, and default lists can be switched off', async () => {
  const { call, refuses, board } = setup();
  const { id, prefs } = await board();
  assert.match(id, /^[0-9a-f]{24}$/);
  assert.equal(prefs.permissionLevel, 'private');
  assert.deepEqual(await call('GET', `/boards/${id}/lists`), []);
  assert.deepEqual(await call('GET', '/members/me/boards', { filter: 'open', fields: 'name' }), [{ id, name: "World's Worst Database" }]);
  const usual = await call('POST', '/boards', { name: 'Usual' });
  assert.deepEqual((await call('GET', `/boards/${usual.id}/lists`)).map(l => l.name), ['To Do', 'Doing', 'Done']);
  await call('PUT', `/boards/${id}`, { closed: true });
  assert.equal((await call('GET', '/members/me/boards', { filter: 'open' })).length, 1);
  assert.equal((await call('GET', '/members/me/boards')).length, 2);
  await refuses(400, 'POST', '/boards/', {});
  await refuses(400, 'POST', '/boards/', { name: 'x', prefs_permissionLevel: 'secret' });
});

test('deleting a board needs it closed first and removes everything on it', async () => {
  const { sim, call, refuses, board, list, card } = setup();
  const keep = await board({ name: 'Keep' }), gone = await board();
  await card((await list(keep.id)).id, 'A♠');
  const { id } = await list(gone.id);
  await card(id, 'A♠');
  await refuses(400, 'DELETE', `/boards/${gone.id}`);
  await call('PUT', `/boards/${gone.id}`, { closed: true });
  await call('DELETE', `/boards/${gone.id}`);
  for (const path of [`/boards/${gone.id}`, `/lists/${id}`, `/lists/${id}/cards`]) await refuses(404, 'GET', path);
  assert.deepEqual([sim.state.boards.length, sim.state.lists.length, sim.state.cards.length], [1, 1, 1]);
});

test('lists can be renamed, moved and archived, and archived ones are hidden by default', async () => {
  const { call, refuses, board, list } = setup();
  const { id } = await board(), a = await list(id, 'a'), b = await list(id, 'b');
  const names = async (params, path = '') => (await call('GET', `/boards/${id}/lists${path}`, params)).map(l => l.name);
  await call('PUT', `/lists/${a.id}`, { name: 'A' });
  assert.deepEqual(await names(), ['A', 'b']);
  await call('PUT', `/lists/${b.id}/pos`, { value: 'top' });
  assert.deepEqual(await names(), ['b', 'A']);
  await call('PUT', `/lists/${b.id}/closed`, { value: true });
  assert.deepEqual([await names(), await names({ filter: 'closed' }), await names({}, '/all')], [['A'], ['b'], ['b', 'A']]);
  const other = await board({ name: 'Other' });
  await call('PUT', `/lists/${a.id}/idBoard`, { value: other.id });
  assert.deepEqual(await names(), []);
  await refuses(404, 'DELETE', `/lists/${a.id}`);   // there is no such call
  await refuses(400, 'PUT', `/lists/${a.id}`, { closed: 'yes' });
  await refuses(400, 'PUT', `/lists/${a.id}`, { nmae: 'typo' });
});

test('pos takes top, bottom or a positive number, and comes back as a number', async () => {
  const { call, refuses, board, list, card } = setup();
  const { id } = await list((await board()).id);
  await card(id, 'middle'); await card(id, 'last'); await card(id, 'first', 'top');
  const at = (await call('GET', `/lists/${id}/cards`)).map(c => c.pos);
  assert.ok(at.every(p => typeof p === 'number' && p > 0));
  const { pos } = await card(id, 'second', (at[0] + at[1]) / 2);
  assert.equal(pos, (at[0] + at[1]) / 2);
  assert.deepEqual((await call('GET', `/lists/${id}/cards`, { fields: 'name' })).map(c => c.name), ['first', 'second', 'middle', 'last']);
  for (const wrong of ['0', '-1', 'middle', '', 'NaN']) await refuses(400, 'POST', '/cards', { idList: id, name: 'x', pos: wrong });
  await refuses(400, 'POST', '/cards', { name: 'x' });
  await refuses(400, 'POST', '/cards', { idList: 'nope', name: 'x' });
  await refuses(404, 'POST', '/cards', { idList: 'f'.repeat(24), name: 'x' });
});

test('cards can be sent as JSON or a form, but not as a body with no type', async () => {
  const { sim, board, list } = setup();
  const idList = (await list((await board()).id)).id;
  const send = (body, type) => sim.fetch(`${API}/cards`, { method: 'POST', body, headers: { ...HEADER, ...(type && { 'Content-Type': type }) } });
  assert.equal((await (await send(JSON.stringify({ idList, name: '10♦', pos: 5 }), 'application/json')).json()).name, '10♦');
  assert.equal((await send(new URLSearchParams({ idList, name: 'K♣' }), 'application/x-www-form-urlencoded')).status, 200);
  assert.equal((await send(JSON.stringify({ idList }))).status, 400);
  assert.equal((await send('{', 'application/json')).status, 400);
});

test('archiving a list leaves its cards open but not visible', async () => {
  const { call, board, list, card } = setup();
  const { id } = await board(), { id: idList } = await list(id);
  await card(idList, 'A♠');
  await call('PUT', `/lists/${idList}`, { closed: true });
  const count = async (path, filter) => (await call('GET', path, filter && { filter })).length;
  assert.equal(await count(`/lists/${idList}/cards`), 0);
  assert.equal(await count(`/lists/${idList}/cards`, 'open'), 1);
  assert.equal((await call('GET', `/boards/${id}`, { fields: 'limits' })).limits.cards.openPerBoard.status, 'ok');
  await call('POST', `/lists/${idList}/archiveAllCards`);
  assert.deepEqual([await count(`/boards/${id}/cards/open`), await count(`/boards/${id}/cards/closed`)], [0, 1]);
});

test('a card read stops at 1000 without saying so, and before reaches the rest', async () => {
  const { call, refuses, board, list, card } = setup();
  const { id } = await list((await board()).id);
  for (let i = 0; i < 1010; i++) await card(id, String(i));
  const page = await call('GET', `/lists/${id}/cards`, { fields: 'name' });
  assert.equal(page.length, 1000);
  const oldest = page.map(c => c.id).sort()[0];
  const rest = await call('GET', `/lists/${id}/cards`, { fields: 'name', before: oldest });
  assert.deepEqual([...rest, ...page].map(c => +c.name), Array.from({ length: 1010 }, (_, i) => i));
  assert.equal((await call('GET', `/lists/${id}/cards`, { since: oldest })).length, 999);
  await refuses(400, 'GET', `/lists/${id}/cards`, { limit: 1001 });
  await refuses(400, 'GET', `/lists/${id}/cards`, { page: 2 });
});

test('object limits refuse with 403 and show in the limits field', async () => {
  const { sim, call, refuses, board, list, card } = setup();
  assert.equal(sim.state.limits.openCardsPerBoard, 5000);
  Object.assign(sim.state.limits, { openCardsPerBoard: 3, openListsPerBoard: 2, totalListsPerBoard: 3, openBoards: 2 });
  const { id } = await board(), a = await list(id), b = await list(id);
  await refuses(403, 'POST', '/lists', { name: 'c', idBoard: id });
  for (const name of ['1', '2', '3']) await card(a.id, name);
  await refuses(403, 'POST', '/cards', { idList: b.id, name: '4' });
  await call('PUT', `/lists/${a.id}`, { closed: true });
  await refuses(403, 'POST', '/cards', { idList: b.id, name: '4' });   // cards in an archived list are still open
  await call('POST', `/lists/${a.id}/archiveAllCards`);
  await card(b.id, '4');
  await list(id);
  await call('PUT', `/lists/${b.id}`, { closed: true });
  await refuses(403, 'POST', '/lists', { name: 'd', idBoard: id });    // archived lists count towards the total
  assert.deepEqual((await call('GET', `/boards/${id}`, { fields: 'limits' })).limits.lists.totalPerBoard, { status: 'disabled', disableAt: 3, warnAt: 2, count: 3 });
  await board({ name: 'Second' });
  await refuses(403, 'POST', '/boards/', { name: 'Third' });
});

test('100 requests per 10 seconds for a token, with the documented body and headers', async () => {
  const { clock, sim } = setup();
  const get = path => sim.fetch(`${API}${path}`, { headers: HEADER });
  const all = await Promise.all(Array.from({ length: 101 }, () => get('/members/me/boards')));
  assert.deepEqual([all[0].headers.get('x-rate-limit-api-token-remaining'), all[0].headers.get('x-rate-limit-api-key-max')], ['99', '300']);
  assert.deepEqual([all[99].status, all[100].status], [200, 429]);
  assert.deepEqual(await all[100].json(), { error: 'API_TOKEN_LIMIT_EXCEEDED', message: 'Rate limit exceeded' });
  clock.advance(10000);
  assert.equal((await get('/members/me/boards')).status, 200);
});

test('more than 200 refusals block the key, and /members/me has its own limit', async () => {
  const { clock, sim } = setup();
  const many = (n, path) => Promise.all(Array.from({ length: n }, () => sim.fetch(`${API}${path}`, { headers: HEADER })));
  const last = (await many(302, '/members/me/boards')).at(-1);
  assert.equal((await last.json()).error, 'API_KEY_LIMIT_EXCEEDED');
  clock.advance(10001);
  assert.ok((await many(60, '/members/me')).every(r => r.ok));
  clock.advance(10001);
  assert.deepEqual((await many(41, '/members/me')).map(r => r.status).slice(39), [200, 429]);
  assert.equal((await many(1, '/members/me/boards'))[0].status, 200);
  clock.advance(900000);
  assert.equal((await many(1, '/members/me'))[0].status, 200);
});

test('unknown paths are 404, and singular names work', async () => {
  const { refuses, call } = setup();
  await refuses(404, 'GET', '/cards');
  await refuses(404, 'POST', '/elephants');
  await refuses(404, 'PATCH', '/members/me');
  await refuses(404, 'GET', '/members/someone');
  await refuses(400, 'GET', '/members/me/boards', { fields: 'nmae' });
  assert.equal((await call('GET', '/member/me')).username, 'simplayer');
});

test('a deck survives a saved state, and tampering spoils it', async () => {
  const first = setup(), bytes = Uint8Array.from({ length: 26 }, (_, i) => i * 9);
  const { id } = await first.list((await first.board()).id, 'WWDB deck');
  for (const c of encode(bytes)[0]) await first.card(id, cardName(c));
  const state = JSON.parse(JSON.stringify(first.sim.state));
  assert.deepEqual(state, first.sim.state);

  const names = Array.from({ length: 52 }, (_, c) => cardName(c));
  const read = async sim => {
    const response = await sim.fetch(`${API}/lists/${id}/cards?fields=name,pos`, { headers: HEADER });
    return decode([(await response.json()).map(c => names.indexOf(c.name))]);
  };
  assert.deepEqual(await read(setup({ state }).sim), bytes);
  const [shown] = first.sim.view();
  assert.deepEqual([shown.id, shown.name, shown.kind, shown.items.length], [id, 'WWDB deck', 'list', 52]);
  for (const kind of ['move', 'remove', 'edit']) {
    const { sim } = setup({ state: structuredClone(state) }), before = sim.view()[0].items;
    assert.equal(sim.tamper(kind, id), true);
    assert.notDeepEqual(sim.view()[0].items, before);
    if (kind === 'move') assert.notDeepEqual(await read(sim).catch(() => null), bytes);
    else await assert.rejects(read(sim));
    assert.equal(sim.tamper(kind, 'no such list'), false);
  }
});

test('injected trouble looks like Trello and a lost reply is still applied', async () => {
  const { sim, raw, call } = setup();
  sim.fail(429, 'drop after');
  assert.equal((await (await raw('GET', '/members/me')).json()).error, 'API_TOKEN_LIMIT_EXCEEDED');
  await assert.rejects(raw('POST', '/boards/', { name: 'Lost' }), TypeError);
  assert.equal((await call('GET', '/members/me/boards')).length, 1);
});
