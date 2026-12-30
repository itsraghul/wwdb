// Tests for the Online Go Server simulator itself, against the facts in docs/apis/ogs.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ogsSim } from '../ogs.js';
import { virtualClock } from '../kit.js';

const API = 'https://online-go.com/api/v1/', SGF = '(;FF[4]GM[1]SZ[19]PB[Black]PW[White]RE[B+R];B[aa];W[bb];B[cc];W[dd];B[ee])';

function setup(options = {}) {
  const clock = virtualClock(), sim = ogsSim({ clock, ...options });
  const call = async (method, path, body, headers = { Authorization: `Bearer ${sim.token}` }) => {
    clock.advance(1000);
    const json = body && !(body instanceof FormData);
    const r = await sim.fetch(API + path, { method, headers: { ...headers, ...(json && { 'Content-Type': 'application/json' }) }, body: json ? JSON.stringify(body) : body });
    const text = await r.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* an SGF, a page or nothing */ }
    return { status: r.status, data, headers: r.headers };
  };
  const library = async () => (await call('GET', 'library/4242')).data;
  const create = async (name, parent = '0', hidden = 1) => {
    const r = await call('POST', 'library/4242/collections', { parent_id: parent, name, private: hidden });
    return r.status === 200 ? (await library()).collections.find(c => c[1] === name)[0] : r;
  };
  const upload = (id, text = SGF, name = 'game.sgf') => {
    const form = new FormData();
    form.append('file', new File([text], name, { type: 'application/x-go-sgf' }));
    return call('POST', `me/games/sgf/${id}`, form);
  };
  return { clock, sim, call, library, create, upload };
}

test('a game can be uploaded, found, read back and deleted', async () => {
  const { sim, call, library, create, upload } = setup();
  const id = await create('WWDB writing'), label = await create('WWDB done', String(id));
  const up = await upload(id);
  assert.deepEqual([up.status, up.data], [200, ''], 'nothing says what was made');
  const { collections, games } = await library(), row = games.find(g => g[2] === id);
  assert.deepEqual(collections.find(c => c[0] === id), [id, 'WWDB writing', true, null]);
  assert.deepEqual(collections.find(c => c[0] === label), [label, 'WWDB done', true, id]);
  assert.equal(row.length, 21); assert.notEqual(row[0], row[1]); assert.equal(row[10], 'Black'); assert.equal(row[14], 'White'); assert.equal(row[20], 'record');
  const sgf = await call('GET', `games/${row[1]}/sgf?without-comments=1`);
  assert.equal(sgf.data, SGF); assert.match(sgf.headers.get('content-type'), /x-go-sgf/);
  assert.deepEqual((await call('GET', `games/${row[1]}`)).data.gamedata.moves, [], 'the JSON has no moves');
  assert.deepEqual(sim.view().find(c => c.id === id), { id, name: 'WWDB writing/WWDB done', kind: 'collection', items: ['Baa Wbb Bcc Wdd Bee'] });
  assert.equal((await call('POST', 'library/4242', { delete_entries: [String(row[0])] })).status, 200);
  assert.equal((await call('GET', `games/${row[1]}/sgf`)).status, 404);
  for (const c of [label, id]) assert.equal((await call('POST', 'library/4242', { delete_collections: [String(c)] })).status, 200);
  assert.equal((await library()).collections.length, 3);
});

test('any text is accepted as a game, but only from a form with an .sgf file', async () => {
  const { call, create, upload, library } = setup(), id = await create('x');
  assert.equal((await upload(id, 'aaa\n')).status, 200);
  const [, game] = (await library()).games.find(g => g[2] === id);
  assert.equal((await call('GET', `games/${game}/sgf`)).data, 'aaa\n');
  assert.equal((await upload(id, SGF, 'game.txt')).status, 400);
  assert.equal((await call('POST', `me/games/sgf/${id}`, { file: SGF })).status, 400);
  assert.equal((await upload(999_999)).status, 404);
});

test('deleting a full collection spills it into the open library', async () => {
  const { call, create, upload, library, sim } = setup(), id = await create('outer'), inner = await create('inner', id);
  await upload(id);
  const [, game] = (await library()).games.find(g => g[2] === id), stranger = () => call('GET', `games/${game}/sgf`, undefined, {});
  assert.equal((await stranger()).status, 403);
  assert.equal((await call('POST', 'library/4242', { delete_collections: [id] })).status, 200);
  assert.equal((await stranger()).status, 200, 'now anyone can read it');
  assert.equal(sim.state.collections.find(c => c.id === inner).parent, null);
});

test('mistakes are refused and change nothing', async () => {
  const { call, sim } = setup(), before = JSON.stringify(sim.state);
  const make = body => call('POST', 'library/4242/collections', { parent_id: '0', name: 'x', private: 1, ...body });
  for (const bad of [{ name: '' }, { name: 'x'.repeat(129) }, { name: 'Tournament games' }, { private: true }, { private: undefined }, { parent_id: 'top' }, { colour: 'red' }]) assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await make({ parent_id: 777 })).status, 404);
  const edit = body => call('POST', 'library/4242', body);
  for (const bad of [{}, { delete_entries: '601' }, { delete_entries: [] }, { rename: 1 }]) assert.equal((await edit(bad)).status, 400, JSON.stringify(bad));
  for (const bad of [{ delete_entries: [601, 777] }, { delete_collections: ['777'] }]) assert.equal((await edit(bad)).status, 404, JSON.stringify(bad));
  assert.equal((await call('GET', 'library/1')).status, 404);
  assert.equal((await call('PUT', 'library/4242', { name: 'x' })).status, 405);
  assert.equal(JSON.stringify(sim.state), before);
});

test('without a valid login only open games can be read', async () => {
  const { call, sim } = setup();
  for (const headers of [{}, { Authorization: 'Bearer wrong' }]) for (const path of ['me/', 'library/4242']) {
    const r = await call('GET', path, undefined, headers);
    assert.equal(r.status, 401); assert.ok(r.data.detail);
  }
  assert.equal((await call('GET', 'games/90003/sgf', undefined, {})).status, 200);
  assert.equal((await call('GET', 'games/90002/sgf', undefined, {})).status, 403);
  sim.revoked = true;
  assert.equal((await call('GET', 'me/')).status, 401);
});

test('requests that come too fast are refused, and pages are not told for how long', async () => {
  const { sim, clock } = setup({ limits: { uploadsPerHour: 1 } }), headers = { Authorization: `Bearer ${sim.token}` };
  const get = async path => { const r = await sim.fetch(API + path, { headers }); return [r.status, await r.text(), r.headers.get('retry-after')]; };
  assert.equal((await get('games/90001/sgf'))[0], 200);
  const [status, text, after] = await get('games/90001/sgf');
  assert.equal(status, 429); assert.match(text, /throttled/); assert.equal(after, null);
  clock.advance(1000);
  assert.deepEqual([(await get('me/'))[0], (await get('me/'))[0], (await get('me/'))[0]], [200, 200, 429]);
});

test('login works with PKCE and no secret, once for each code', async () => {
  const { sim, call } = setup(), verifier = 'a'.repeat(43);
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(verifier))).toString('base64url');
  const start = () => new URL(sim.authorise(`https://online-go.com/oauth2/authorize/?${new URLSearchParams({ response_type: 'code', client_id: 'app', redirect_uri: 'http://localhost:1/back', scope: 'read write', state: 's', code_challenge: challenge, code_challenge_method: 'S256' })}`));
  const post = (path, body) => sim.fetch(`https://online-go.com/oauth2/${path}/`, { method: 'POST', body: new URLSearchParams(body) });
  const good = { grant_type: 'authorization_code', redirect_uri: 'http://localhost:1/back', client_id: 'app', code_verifier: verifier };
  for (const wrong of [{ code_verifier: 'b'.repeat(43) }, { redirect_uri: 'http://localhost:1/' }, { client_id: 'other' }]) {
    assert.equal((await post('token', { ...good, code: start().searchParams.get('code'), ...wrong })).status, 400);
  }
  const back = start(), code = back.searchParams.get('code');
  assert.equal(back.searchParams.get('state'), 's');
  const r = await post('token', { ...good, code });
  assert.deepEqual(await r.json(), { access_token: sim.token, token_type: 'Bearer', expires_in: 2_592_000, refresh_token: 'sim-refresh', scope: 'read write' });
  assert.equal((await post('token', { ...good, code })).status, 400);
  assert.equal((await post('revoke_token', { token: sim.token, client_id: 'app' })).status, 200);
  assert.equal((await call('GET', 'me/')).status, 401);
});

test("tampering changes a WWDB game's stones and never the user's own", async () => {
  const { sim, create, upload } = setup(), id = await create('WWDB writing');
  await upload(id);
  const items = () => sim.view().find(c => c.id === id).items[0];
  for (const [kind, expected] of [['move', 'Bcc Wbb Baa Wdd Bee'], ['remove', 'Bcc Wbb Baa Wdd'], ['edit', 'Bcc Wbb Bab Wdd']]) {
    assert.equal(sim.tamper(kind, id), true); assert.equal(items(), expected);
  }
  assert.equal(sim.tamper('edit', 501), false); assert.equal(sim.tamper('edit', 503), false);
});
