// Runs against a simulator written from Habitica's source code, never the real Habitica.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HabiticaBackend, LIMITS } from '../src/habitica-backend.js';
import { habiticaSim, CLIENT } from '../../../sim/habitica.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';

const newSim = options => habiticaSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new HabiticaBackend({ client: CLIENT, getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const ownStuff = s => {
  const ours = s.state.tags.filter(t => !t.challenge && /^WWDB /.test(t.name)).map(t => t.id);
  return structuredClone([s.state.tags.filter(t => !ours.includes(t.id)), s.state.tasks.filter(t => !t.tags.some(x => ours.includes(x)))]);
};
contract('Habitica', { sim: newSim, make, big: 100, ownStuff });

const API = 'https://habitica.com/api/v3', MINUTE = 60_000, RECORD = /^WWDB [0-9a-f]{24}-/;
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const tagged = (s, id) => s.state.order.rewards.map(r => s.state.tasks.find(t => t.id === r)).filter(t => t?.tags.includes(id));
const records = s => s.state.tags.filter(t => RECORD.test(t.name));
const ours = s => s.state.tags.filter(t => !t.challenge && /^WWDB /.test(t.name));
const steps = (s, from) => s.log.slice(from).map(r => `${r.method} ${r.path.replace('/api/v3', '').replace(/[0-9a-f-]{36}/, 'ID')}`);
const count = (list, what) => list.filter(x => x === what).length;

test('a save is three writes, and the rewards say nothing but their prices', async () => {
  const s = newSim(), db = await open(s), before = s.log.length;
  const { url, rewards } = await db.put('k', 'hello');
  assert.deepEqual(steps(s, before).filter(x => !x.startsWith('GET')), ['POST /tags', 'POST /tasks/user', 'PUT /tags/ID']);
  assert.equal(url, 'https://habitica.com');
  const [tag] = records(s), mine = tagged(s, tag.id);
  assert.deepEqual(mine.map(t => ({ text: t.text, price: t.value })), rewards, 'in reading order, from the top');
  assert.equal(rewards[0].text, 'One nap');
  assert.ok(mine.every(t => t.type === 'reward' && t.notes === ''));
});

test('a 100-byte record is 22 rewards, a full one 27, and replacing one takes a minute or two', async () => {
  for (const [plain, pieces] of [[100, 22], [LIMITS.recordBytes, 27]]) {
    const s = newSim(), db = await open(s), value = 'x'.repeat(plain - JSON.stringify({ k: 'k', v: '' }).length);
    await db.put('k', value);
    assert.equal(tagged(s, records(s)[0].id).length, pieces);
    const before = s.log.length, began = s.clock.now();
    await db.put('k', value.replace('x', 'y'));
    assert.equal(count(steps(s, before), 'DELETE /tasks/ID'), pieces);
    assert.ok(s.clock.now() - began < 2 * MINUTE, `${(s.clock.now() - began) / 1000} s`);
    assert.equal(ours(s).length, 2); // the cover and one record
    assert.equal(s.log.filter(r => r.status === 429).length, 0);
  }
  await assert.rejects((await open(newSim())).put('k', 'x'.repeat(LIMITS.recordBytes)), { code: 'limit' });
});

test('it slows down before Habitica has to say so, and leaves a few requests for the user', async () => {
  const s = newSim(), waits = [], left = [], db = make(s, { onWait: ms => waits.push(ms), fetch: async (...a) => { const r = await s.fetch(...a); left.push(Number(r.headers.get('X-RateLimit-Remaining'))); return r; } });
  await db.connect('passphrase');
  for (let i = 0; i < 4; i++) await db.put('k', 'x'.repeat(90) + i);
  assert.equal(s.log.filter(r => r.status === 429).length, 0);
  assert.equal(Math.min(...left), 5);
  assert.ok(waits.length > 2 && waits.every(ms => ms <= MINUTE));
});

test('a wrong clock only makes it wait longer', async () => {
  for (const skew of [-3 * 3_600_000, -20_000, 20_000, 3 * 3_600_000]) {
    const s = newSim(), db = await open(s, { now: () => s.clock.now() + skew });
    await db.put('k', 'x'.repeat(90)); await db.put('k', 'y'.repeat(90));
    assert.equal(await db.get('k'), 'y'.repeat(90));
    assert.equal(s.log.filter(r => r.status === 429).length, 0, `${skew}`);
  }
});

test('without the rate limit headers it goes at a slow, even pace', async () => {
  const s = newSim(), times = [], db = make(s, { fetch: async (...a) => { times.push(s.clock.now()); const r = await s.fetch(...a); return new Response(await r.text(), { status: r.status }); } });
  await db.connect('passphrase'); await db.put('k', 1);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 2400);
});

test('a maker ID is required and sent with every request, next to the login, and never in an address', async () => {
  const s = newSim(), seen = [];
  for (const client of [undefined, '', 'WWDB', s.token.user, `${s.token.user}-`, `x${CLIENT}`, `${CLIENT}\n`, `${s.token.user}-two words`]) assert.throws(() => make(s, { client }), { code: 'input', message: /client/ }, String(client));
  const db = await open(s, { fetch: (url, o) => { seen.push([url, o.headers]); return s.fetch(url, o); } });
  await db.put('k', 1);
  for (const [url, h] of seen) {
    assert.deepEqual([h['x-client'], h['x-api-user'], h['x-api-key']], [CLIENT, s.token.user, s.token.key]);
    assert.ok(!url.includes(s.token.user) && !url.includes(s.token.key));
  }
});

test('a half-pasted login is refused before anything is sent', async () => {
  const s = newSim();
  for (const token of [{ user: s.token.user, key: 'abc' }, { user: '', key: s.token.key }, { user: s.token.user }, { user: s.token.user, key: `${s.token.key} ` }]) {
    await assert.rejects(make(s, { getToken: () => token }).connect('passphrase'), e => e.code === 'auth' && !e.message.includes(s.token.key));
  }
  assert.equal(s.log.length, 0);
});

test('a 401 about something else does not count as an ended login', async () => {
  const s = newSim();
  await assert.rejects(make(s, { fetch: async () => Response.json({ success: false, error: 'NotAuthorized', message: 'Your account has been blocked.' }, { status: 401 }) }).connect('passphrase'), { code: 'habitica', message: /blocked/ });
  const old = s.token;
  s.token = { ...old, key: old.user }; // the user changed their password, which makes a new token
  await assert.rejects(make(s, { getToken: () => old }).connect('passphrase'), { code: 'auth' });
});

test('a batch that is only half saved is never committed, and is cleared away', async () => {
  const s = newSim(), db = await open(s), mine = ownStuff(s);
  await db.put('k', 'old');
  s.saveOnly = 3;
  await assert.rejects(db.put('k', 'new'), { message: /^Nothing was saved/ });
  assert.equal(await db.get('k'), 'old');
  assert.equal(ours(s).length, 2); assert.deepEqual(ownStuff(s), mine);
});

test('a time-out from the database leaves the outcome open, like a dropped connection', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  let armed = true;
  const risky = make(s, { fetch: async (url, o = {}) => {
    const r = await s.fetch(url, o); // the change is made, and then the answer says it took too long
    if (armed && o.method === 'PUT') { armed = false; return Response.json({ success: false, error: 'RequestTimeout' }, { status: 408 }); }
    return r;
  } });
  await risky.connect('passphrase');
  await assert.rejects(risky.put('k', 'new'), { message: /may not have gone through/ });
  assert.equal(await db.get('k'), 'new');
});

test('a delete counts from its first change, and the next save finishes one that was cut off', async () => {
  const s = newSim(), db = await open(s), mine = ownStuff(s);
  await db.put('k', 'x'.repeat(80)); await db.put('other', 1);
  let writes = 0;
  const cut = await open(s, { fetch: (url, o = {}) => { if ((o.method ?? 'GET') !== 'GET' && ++writes > 4) throw new TypeError('Failed to fetch'); return s.fetch(url, o); } });
  await assert.rejects(cut.delete('k'), { code: 'network' });
  assert.equal(await db.get('k'), undefined);
  assert.deepEqual((await db.list()).map(r => r.key), ['other']);
  assert.equal(ours(s).length, 3);
  await db.put('other', 2);
  assert.equal(ours(s).length, 2); assert.deepEqual(ownStuff(s), mine);
});

// A window sends its first rewards and closes. `lands(url, options)` says before which later request they arrive.
async function latecomer(s, lands) {
  const late = [], first = make(s, { fetch: async (url, o = {}) => {
    if (late.length) throw new TypeError('Failed to fetch');
    if (o.method === 'POST' && url.endsWith('/tasks/user')) { late.push([url, o]); throw new TypeError('Failed to fetch'); }
    return s.fetch(url, o);
  } });
  await assert.rejects(first.connect('passphrase'), { code: 'network' });
  return make(s, { fetch: async (url, o = {}) => { if (late.length && lands(url, o)) await s.fetch(...late.pop()); return s.fetch(url, o); } });
}

test('rewards that arrive just before their tag is deleted are found and deleted', async () => {
  const s = newSim(), mine = ownStuff(s), db = await latecomer(s, (url, o) => o.method === 'DELETE' && url.includes('/tags/'));
  await assert.rejects(db.connect('passphrase'), { startOver: true });
  await db.startOver('passphrase');
  assert.ok(steps(s, 0).filter(x => x === 'POST /tasks/user').length === 2, 'they did arrive');
  assert.equal(ours(s).length, 1); assert.deepEqual(ownStuff(s), mine);
});

test('rewards that arrive after their tag is gone are swept up by the next save, or by an erase', async () => {
  for (const next of ['put', 'erase']) {
    let gone = false;
    const s = newSim(), mine = ownStuff(s), db = await latecomer(s, (url, o) => gone && o.method === 'PUT');
    await assert.rejects(db.connect('passphrase'), { startOver: true });
    gone = true; // the first PUT after this is the new cover's
    await db.startOver('passphrase');
    assert.notDeepEqual(ownStuff(s), mine, 'they are there, without an owner');
    // The user's own reward with the same text stays, and so does one that also has a tag of theirs.
    const [extra] = s.state.tasks.filter(t => t.text === '3 excuses' && !s.state.tags.some(x => t.tags.includes(x.id)));
    extra.tags.push(s.state.tags.find(t => t.name === 'Work').id);
    await (next === 'put' ? db.put('k', 1) : db.erase());
    assert.deepEqual(ownStuff(s), [mine[0], [...mine[1], extra]]);
  }
});

test('anything the user put under a WWDB tag stops that tag from being deleted', async () => {
  const s = newSim(), db = await open(s);
  await db.put('a', 1); await db.put('b', 2);
  const id = records(s)[1].id, [nap] = tagged(s, id), habit = s.state.tasks.find(t => t.type === 'habit'), ice = s.state.tasks.find(t => t.text === 'Ice cream');
  const cases = { 'a habit': () => habit.tags.push(id), 'a reward': () => ice.tags.push(id), 'a note': () => { nap.notes = 'Remember this'; }, 'a new name': () => { nap.text = 'A long nap'; } };
  const clean = JSON.stringify(s.state);
  for (const [what, add] of Object.entries(cases)) {
    add();
    const before = JSON.stringify(s.state);
    await assert.rejects(db.delete('b'), { code: 'habitica', message: /did not delete/ }, what);
    await assert.rejects(db.erase(), { code: 'habitica' }, what);
    assert.equal(JSON.stringify(s.state), before, what);
    for (const t of [habit, ice, nap]) Object.assign(t, JSON.parse(clean).tasks.find(x => x.id === t.id));
  }
  assert.equal(await db.delete('b'), true);
  await db.erase();
  assert.equal(ours(s).length, 0);
});

test('a tag that came with a challenge is never WWDB\'s, whatever its name', async () => {
  const s = newSim(); // it has one named like a cover
  const db = await open(s);
  await db.put('k', 1); await db.erase();
  assert.ok(s.state.tags.some(t => t.challenge && t.name === 'WWDB cover 0badcafe'));
});

test('resetting the account is noticed, and starting over works', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  s.state.tasks = []; s.state.order.rewards = []; // Habitica deletes every task, and keeps the tags
  await assert.rejects(db.get('k'), { code: 'damaged' });
  await assert.rejects(open(s), { code: 'damaged', startOver: true });
  await make(s).startOver('passphrase');
  const again = await open(s);
  await again.put('k', 2);
  assert.equal(await again.get('k'), 2);
});

test('a reply without a list is an error, not an empty account', async () => {
  const s = newSim(), before = JSON.stringify(s.state);
  for (const body of [{ success: true }, { success: true, data: {} }, {}]) await assert.rejects(make(s, { fetch: async () => Response.json(body) }).connect('passphrase'), { code: 'habitica' });
  assert.equal(JSON.stringify(s.state), before);
});
