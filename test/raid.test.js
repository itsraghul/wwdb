import test from 'node:test';
import assert from 'node:assert/strict';
import { Raid, split, rebuild, readPiece, assemble, overview } from '../src/raid.js';
import { fakeShelf, ShelfBackend } from './fake-shelf.js';

// Four shelves stand in for four platforms.
async function rack({ codes = 'abcd', limits = {} } = {}) {
  const clock = { time: Date.UTC(2027, 0, 5) }, plugs = Object.fromEntries([...codes].map(c => [c, true])), shelves = {}, dbs = {};
  const connect = async () => {
    const mine = {};
    for (const c of codes) {
      mine[c] = new ShelfBackend({ getToken: () => 'token', fetch: (...r) => shelves[c].fetch(...r), wait: async ms => { clock.time += ms; }, now: () => clock.time });
      await mine[c].connect('passphrase');
    }
    return mine;
  };
  for (const c of codes) shelves[c] = fakeShelf();
  Object.assign(dbs, await connect());
  const window = mine => new Raid({ now: () => clock.time, platforms: () => [...codes].map(code => ({ code, name: `Shelf ${code.toUpperCase()}`, limits: limits[code] ?? mine[code].limits, db: plugs[code] ? mine[code] : null })) });
  return { clock, plugs, shelves, dbs, raid: window(dbs), another: async () => window(await connect()) };
}
const mirror = on => ({ mode: 'mirror', on }), parity = on => ({ mode: 'parity', on });
const states = row => row.pieces.map(p => p.state).join(' ');
const spoil = (shelf, name = /-/) => { const box = shelf.boxes.findLast(b => name.test(b.name) && !/cover/.test(b.name)); box.bytes[20] ^= 1; };

test('any two of three parts rebuild every length, and parts that do not fit are refused', () => {
  for (let n = 0; n < 40; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(n)), parts = split(bytes);
    assert.deepEqual(rebuild(parts, n), bytes);
    for (let gone = 0; gone < 3; gone++) assert.deepEqual(rebuild(parts.map((p, i) => i === gone ? undefined : p), n), bytes);
  }
  const parts = split(new Uint8Array([1, 2, 3, 4]));
  parts[2][0] ^= 1;
  assert.throws(() => rebuild(parts, 4), { code: 'damaged' });
});

test('a mirror survives losing all but one platform', async () => {
  const { raid, plugs } = await rack();
  const value = { name: 'Zoë 😀', plans: ['pro', null, 1.5] };
  await raid.put('cus_001', value, mirror(['a', 'c', 'd']));
  assert.deepEqual((await raid.get('cus_001')).value, value);
  Object.assign(plugs, { a: false, c: false });
  const row = await raid.get('cus_001');
  assert.deepEqual(row.value, value);
  assert.equal(states(row), 'away away good'); assert.equal(row.whole, false); assert.equal(row.mode, 'mirror');
  plugs.d = false;
  await assert.rejects(raid.get('cus_001'), { code: 'missing', message: /may be on Shelf A, Shelf C and Shelf D/ });
});

test('parity survives losing any one platform, but not two', async () => {
  const { raid, plugs, dbs } = await rack();
  for (const value of ['', 'Asha Raman, pro plan', { a: [1, 2, 3] }, null, 0]) {
    await raid.put('k', value, parity(['b', 'a', 'd']));
    for (const gone of 'abd') {
      plugs[gone] = false;
      const row = await raid.get('k');
      assert.deepEqual(row.value, value); assert.equal(row.whole, false);
      plugs[gone] = true;
    }
    assert.equal((await raid.get('k')).whole, true);
  }
  assert.ok(!JSON.stringify(await dbs.a.get('raid:k')).includes('Asha'));
  Object.assign(plugs, { a: false, b: false });
  await assert.rejects(raid.get('k'), { code: 'missing', message: /Too few pieces/ });
});

test('damaged and deleted pieces are survived, named and repaired', async () => {
  const { raid, shelves, dbs, plugs } = await rack();
  await raid.put('k', 'the right value', parity(['a', 'b', 'c']));
  spoil(shelves.b);
  let row = await raid.get('k');
  assert.equal(row.value, 'the right value'); assert.equal(states(row), 'good broken good'); assert.ok(row.pieces[1].why);
  assert.deepEqual(await raid.repair('k'), ['Shelf B']);
  assert.equal((await raid.get('k')).whole, true);
  await dbs.c.delete('raid:k');
  assert.equal(states(await raid.get('k')), 'good good gone');
  await raid.repair('k');
  plugs.a = false; // the repaired piece has to be as good as the first one
  assert.equal((await raid.get('k')).value, 'the right value');
  await assert.rejects(raid.repair('k'), { code: 'missing', message: /Connect Shelf A first/ });
  plugs.a = true;
  assert.deepEqual(await raid.repair('k'), []);
  spoil(shelves.a); spoil(shelves.b);
  await assert.rejects(raid.get('k'), { code: 'damaged' });
  await assert.rejects(raid.repair('k'), { code: 'damaged' });
});

test('nothing is saved or deleted while a platform that holds the record is away', async () => {
  const { raid, plugs, shelves, dbs } = await rack();
  await raid.put('k', 1, mirror(['a', 'b']));
  plugs.b = false;
  const before = JSON.stringify(shelves.a.boxes);
  await assert.rejects(raid.put('k', 2, mirror(['a', 'c'])), { code: 'missing', message: /Nothing was saved.*Shelf B/ });
  await assert.rejects(raid.delete('k'), { code: 'missing', message: /Nothing was deleted.*Shelf B/ });
  assert.equal(JSON.stringify(shelves.a.boxes), before);
  plugs.b = true;
  shelves.b.fail('drop', 'drop', 'drop', 'drop');
  await assert.rejects(raid.put('k', 2, mirror(['a', 'b'])), { code: 'missing' });
  shelves.b.fail();
  assert.equal((await raid.get('k')).value, 1);
  // Moving to other platforms takes the old pieces away, so they can't come back later.
  await raid.put('k', 3, parity(['b', 'c', 'd']));
  assert.equal(await dbs.a.get('raid:k'), undefined);
  assert.equal((await raid.get('k')).value, 3);
  assert.equal(await raid.delete('k'), true); assert.equal(await raid.delete('k'), false);
  assert.equal(await raid.get('k'), undefined);
});

test('a piece that is too big for one platform stops the save before anything is written', async () => {
  const { raid, shelves } = await rack({ limits: { b: { recordBytes: 60 } } });
  const before = JSON.stringify(Object.values(shelves).map(s => s.boxes));
  await assert.rejects(raid.put('k', 'x'.repeat(50), mirror(['a', 'b'])), { code: 'limit', message: /Shelf B can be up to 60 bytes/ });
  for (const [on, mode] of [[['a'], 'mirror'], [['a', 'b'], 'parity'], [['a', 'a'], 'mirror'], [['a', 'z'], 'mirror'], [['a', 'b'], 'raid 7']]) await assert.rejects(raid.put('k', 1, { mode, on }), { code: 'input' });
  await assert.rejects(raid.put('k', NaN, mirror(['a', 'c'])), { code: 'input' });
  await assert.rejects(raid.put('', 1, mirror(['a', 'c'])), { code: 'input' });
  assert.equal(JSON.stringify(Object.values(shelves).map(s => s.boxes)), before);
});

test('a save that stops halfway says so, and the last full save can still be read', async () => {
  const { raid, shelves } = await rack();
  await raid.put('k', 'old', parity(['a', 'b', 'c']));
  let writes = 0;
  shelves.b.onRequest = async entry => { if (entry.startsWith('POST') && ++writes) throw new TypeError('gone'); };
  await assert.rejects(raid.put('k', 'new', parity(['a', 'b', 'c'])), { code: 'network', message: /Only partly saved: Shelf A took its piece, but Shelf B did not/ });
  shelves.b.onRequest = null;
  let row = await raid.get('k');
  assert.equal(row.value, 'old'); assert.equal(row.newer, true); assert.equal(states(row), 'old good good');
  await raid.repair('k');
  row = await raid.get('k');
  assert.equal(row.value, 'old'); assert.equal(row.newer, false); assert.equal(row.whole, true);
});

test('several cut-off saves in a row still leave the last full save readable', async () => {
  const { raid, shelves } = await rack();
  await raid.put('k', 'old', parity(['a', 'b', 'c']));
  for (const stuck of ['b', 'c', 'a', 'b', 'c']) { // each time another platform refuses to take part
    shelves[stuck].onRequest = async entry => { if (entry.startsWith('POST')) throw new TypeError('gone'); };
    await assert.rejects(raid.put('k', 'new', parity(['a', 'b', 'c'])), { code: 'network' });
    shelves[stuck].onRequest = null;
    assert.ok(['old', 'new'].includes((await raid.get('k')).value));
  }
});

test('two windows saving the same record at once never both succeed with different values', async () => {
  const { raid, shelves, another } = await rack(), other = await another();
  await raid.put('k', 'start', mirror(['a', 'b']));
  let cut = null;
  shelves.b.onRequest = async entry => { if (entry.startsWith('POST') && !cut) { cut = other.put('k', 'theirs', mirror(['a', 'b'])).then(() => 'ok', e => e.code); await cut; } };
  const mine = await raid.put('k', 'mine', mirror(['a', 'b'])).then(() => 'ok', e => e.code), theirs = await cut;
  shelves.b.onRequest = null;
  assert.ok(!(mine === 'ok' && theirs === 'ok'), `${mine} and ${theirs}`);
  const { value } = await raid.get('k');
  if (mine === 'ok') assert.equal(value, 'mine');
  if (theirs === 'ok') assert.equal(value, 'theirs');
});

test('pieces in the wrong place, of the wrong shape or from a newer version are refused', async () => {
  const good = ['m1', 5, 'abc', 'ab', 'value'], half = ['p1', 5, 'abc', 'abc', 3, 'AAA='];
  assert.equal(readPiece(good, 'a').value, 'value'); assert.equal(readPiece(half, 'c').part.length, 2);
  assert.throws(() => readPiece(['m2', 5, 'abc', 'ab', 1], 'a'), { code: 'version' });
  for (const bad of [null, 'text', [], ['m1'], ['m1', 0, 'abc', 'ab', 1], ['m1', 5, 'abc', 'aab', 1], ['m1', 5, 'abc', 'a', 1], ['m1', 5, 'abc', 'bc', 1], [...good, 1], ['p1', 5, 'abc', 'ab', 3, 'AAA='], ['p1', 5, 'abc', 'abc', 9, 'AAA='], ['p1', 5, 'abc', 'abc', 3, '!'], ['p1', 5, 'abc', 'abc', 3]]) assert.throws(() => readPiece(bad, 'a'), { code: 'damaged' }, JSON.stringify(bad));
  assert.throws(() => assemble([readPiece(good, 'a'), readPiece(['m1', 5, 'abc', 'ab', 'other'], 'b')]), { code: 'damaged' });
  // An ordinary record under the same name doesn't pass for a piece.
  const { raid, dbs } = await rack();
  await raid.put('k', 1, mirror(['a', 'b']));
  await dbs.a.put('raid:k', 'surprise', { raid: true });
  const row = await raid.get('k');
  assert.equal(row.value, 1); assert.equal(states(row), 'broken good');
});

test('an ordinary save can\'t replace a piece of a RAID record', async () => {
  const { raid, dbs } = await rack();
  await raid.put('admin', 'real', mirror(['a', 'b']));
  for (const c of ['a', 'b']) await assert.rejects(dbs[c].put('raid:admin', ['m1', 999999999, 'zzz', 'ab', 'forged']), { code: 'input' });
  const row = await raid.get('admin');
  assert.equal(row.value, 'real'); assert.equal(states(row), 'good good');
  await raid.put('admin', 'newer', mirror(['a', 'b']));
  assert.equal((await raid.get('admin')).value, 'newer');
});

test('the overview works from lists that were already read', async () => {
  const { raid, dbs } = await rack();
  await raid.put('one', 'first', mirror(['a', 'b']));
  await raid.put('two', 'second', parity(['a', 'b', 'c']));
  await dbs.a.put('plain', 1);
  const lists = async open => Promise.all([...'abcd'].map(async code => ({ code, name: code, rows: open.includes(code) ? await dbs[code].list() : null })));
  const all = overview(await lists('abcd'));
  assert.deepEqual(all.map(r => [r.key, r.value, r.whole]), [['one', 'first', true], ['two', 'second', true]]);
  const [one, two] = overview(await lists('c'));
  assert.equal(two, undefined); assert.equal(one.key, 'two'); assert.equal(one.code, 'missing'); assert.equal(states(one), 'away away good');
});

// Random saves, cut-off saves, damage, deletions, pulled plugs and repairs. Whatever was saved in full must stay readable
// while at most one platform is hurt, and nothing may come back that was never sent.
test('random trouble never loses or changes a finished save', { timeout: 120_000 }, async () => {
  for (let seed = 1; seed <= 12; seed++) {
    let x = seed * 2654435761 >>> 0;
    const random = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
    const { raid, plugs, shelves, dbs, clock } = await rack();
    let sure, maybe = [], hurt = null; // the last full save, what cut-off saves may have left, and the one hurt platform
    for (let step = 0; step < 40; step++) {
      clock.time += 3_600_000;
      const what = random(6), at = 'abc'[random(3)], tell = `seed ${seed}, step ${step}`;
      if (what <= 1) {
        const value = `v${step}`, on = ['a', 'b', 'c'], mode = random(2) ? 'mirror' : 'parity';
        const cut = random(2) ? random(60) : Infinity;
        let n = 0;
        for (const s of Object.values(shelves)) s.onRequest = async () => { if (n++ >= cut) throw new TypeError('gone'); };
        const e = await raid.put('k', value, { mode, on }).then(() => null, e => e);
        for (const s of Object.values(shelves)) s.onRequest = null;
        if (!e) { sure = value; maybe = []; hurt = null; }
        else { assert.ok(e.code, `${tell}: ${e.stack}`); maybe.push(value); hurt ??= 'a cut-off save'; }
      } else if (what === 2 && !hurt && sure) { spoil(shelves[at]); hurt = at; }
      else if (what === 3 && !hurt && sure) { await dbs[at].delete('raid:k'); hurt = at; }
      else if (what === 4 && sure) {
        const done = await raid.repair('k').then(() => true, e => { assert.ok(e.code === 'limit', `${tell}: ${e.stack}`); return false; });
        if (done) { const { value } = await raid.get('k'); assert.ok([sure, ...maybe].includes(value), tell); sure = value; maybe = []; hurt = null; }
      }
      const gone = !hurt && random(2) ? 'abc'[random(3)] : null;
      if (gone) plugs[gone] = false;
      if (sure) {
        const row = await raid.get('k').catch(e => e);
        if (row instanceof Error) assert.fail(`${tell}: lost ${sure}: ${row.message}`);
        else assert.ok([sure, ...maybe].includes(row.value), `${tell}: got ${row.value} instead of ${sure}`);
      }
      if (gone) plugs[gone] = true;
    }
  }
});
