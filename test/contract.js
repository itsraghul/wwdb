// The promises every connector makes, run against that platform's simulator.
// Use it from a test file: contract('Trello', { sim, make, big, ownStuff }).
//   sim()               a fresh simulator on a virtual clock
//   make(sim, options)  a connector wired to it, not yet connected
//   big                 length of a long value that still fits this platform's record limit
//   ownStuff(sim)       the user's own things, which must be the same before and after
import test from 'node:test';
import assert from 'node:assert/strict';

const PASS = 'correct horse', DAY = 86_400_000;
const OURS = /^(WWDB |cover |art-[0-9a-f]|[0-9a-f]{24}-)/;

export function contract(name, { sim: newSim, make, big, kinds = ['move', 'remove', 'edit'], ownStuff }) {
  const wired = s => ({ now: s.clock.now, wait: s.clock.sleep, fetch: s.fetch });
  const connect = async (s, more = {}) => { const db = make(s, { ...wired(s), ...more }); await db.connect(PASS); s.clock.advance(DAY); return db; };
  const put = async (s, db, ...args) => { s.clock.advance(DAY); return db.put(...args); };

  test(`${name}: a fresh browser restores everything, and the platform only ever gets one request at a time`, async () => {
    const s = newSim(), a = await connect(s), values = { cus_1: { name: 'Asha 😀', mrr: 49 }, empty: '', big: 'x'.repeat(big) };
    for (const [k, v] of Object.entries(values)) await put(s, a, k, v);
    await put(s, a, 'cus_1', { name: 'Asha 😀', mrr: 59 });
    // Everything the platform keeps survives being saved and loaded as JSON.
    s.state = JSON.parse(JSON.stringify(s.state));
    const b = await connect(s);
    assert.deepEqual(await b.get('cus_1'), { name: 'Asha 😀', mrr: 59 });
    assert.equal(await b.get('empty'), ''); assert.equal(await b.get('big'), values.big); assert.equal(await b.get('nope'), undefined);
    assert.deepEqual((await b.list()).map(r => r.key).sort(), ['big', 'cus_1', 'empty']);
    assert.equal(await b.delete('empty'), true); assert.equal(await b.delete('empty'), false);
    assert.equal(await b.get('empty'), undefined);
    assert.equal(s.busiest, 1);
  });

  test(`${name}: nothing readable reaches the platform`, async () => {
    const s = newSim();
    let sent = '';
    const a = make(s, { ...wired(s), fetch: (u, o = {}) => { sent += `${u} ${o.body ?? ''}\n`; return s.fetch(u, o); } });
    await a.connect('hunter2 passphrase'); await put(s, a, 'secret-key', 'Asha Raman');
    const all = decodeURIComponent(sent.replaceAll('+', ' ').replace(/%(?![0-9a-f]{2})/gi, '')) + JSON.stringify(s.state);
    for (const word of ['hunter2', 'secret-key', 'Asha', 'Raman']) assert.ok(!all.includes(word), word);
  });

  test(`${name}: pieces changed by hand give an error, never a wrong value`, async () => {
    const s = newSim(), a = await connect(s);
    await put(s, a, 'k', 'the right value');
    const clean = JSON.stringify(s.state);
    for (const kind of kinds) for (const c of s.view().filter(c => OURS.test(c.name))) {
      s.state = JSON.parse(clean);
      s.clock.advance(DAY);
      if (!s.tamper(kind, c.id)) continue;
      const cover = /cover/i.test(c.name), what = `${kind} in ${c.name}`;
      if (cover) await assert.rejects(make(s, wired(s)).connect(PASS), e => ['damaged', 'passphrase'].includes(e.code), what);
      else {
        await assert.rejects(a.get('k'), e => ['damaged', 'unfinished'].includes(e.code), what);
        const [row] = await a.list();
        assert.ok(row.error && !('value' in row), what);
        assert.equal(await a.forget(row.title), true);
        assert.deepEqual(await a.list(), []);
      }
    }
  });

  test(`${name}: nothing is saved into a database that a new browser could not open`, async () => {
    const s = newSim(), a = await connect(s);
    await put(s, a, 'k', 1);
    assert.ok(s.tamper('edit', s.view().find(c => /cover/i.test(c.name)).id));
    await assert.rejects(put(s, a, 'k', 2), { code: 'damaged', message: /Nothing was saved/ });
    assert.equal(await a.get('k'), 1); // still readable here, so it can be copied out
  });

  test(`${name}: a wrong passphrase, an ended login and an early call are reported and change nothing`, async () => {
    const s = newSim(), a = await connect(s);
    await put(s, a, 'k', 1);
    const before = JSON.stringify(s.view());
    await assert.rejects(make(s, wired(s)).connect('wrong passphrase'), { code: 'passphrase' });
    await assert.rejects(make(s, wired(s)).get('k'), { code: 'locked' });
    s.revoked = true;
    await assert.rejects(a.put('k', 2), { code: 'auth' });
    s.revoked = false;
    assert.equal(JSON.stringify(s.view()), before);
  });

  test(`${name}: a short passphrase can't start a database, and only RAID may save under its own keys`, async () => {
    const s = newSim();
    await assert.rejects(make(s, wired(s)).connect('1234567'), { code: 'passphrase', message: /at least 8/ });
    assert.equal(s.view().filter(c => /cover/i.test(c.name)).length, 0);
    const a = await connect(s);
    await assert.rejects(put(s, a, 'raid:k', 1), { code: 'input', message: /RAID/ });
    assert.equal(await a.get('raid:k'), undefined);
    await put(s, a, 'raid:k', 1, { raid: true });
    assert.equal(await a.get('raid:k'), 1);
  });

  test(`${name}: leaving removes everything WWDB made and nothing else`, async () => {
    const s = newSim(), mine = ownStuff(s), a = await connect(s);
    await put(s, a, 'a', 1); await put(s, a, 'b', 2);
    assert.ok(Array.isArray(await a.erase()));
    assert.deepEqual(ownStuff(s), mine);
    assert.equal(s.view().filter(c => OURS.test(c.name)).length, 0);
    await assert.rejects(a.get('a'), { code: 'locked' });
    const b = await connect(s); // it can be set up again
    assert.deepEqual(await b.list(), []);
  });

  test(`${name}: random trouble never produces a wrong value`, async () => {
    for (const seed of [1, 2, 3]) {
      const s = newSim(), a = await connect(s), possible = new Map();
      s.chaos({ seed, rate: 0.03 });
      for (let i = 0; i < 6; i++) {
        const key = 'k' + i % 2, value = `${seed}-${i}`;
        try { await put(s, a, key, value); possible.set(key, new Set([value])); }
        catch (e) {
          assert.ok(e.code, `an unexpected error: ${e.stack}`);
          // A failed save may leave the old value or the new one, and a dropped connection can't tell which.
          if (!possible.has(key)) possible.set(key, new Set([undefined]));
          possible.get(key).add(value);
        }
      }
      s.chaos(null);
      for (const [key, values] of possible) {
        const got = await a.get(key).catch(e => { assert.ok(['unfinished', 'conflict'].includes(e.code), `seed ${seed}: ${e.stack}`); return e; });
        assert.ok(got instanceof Error || values.has(got), `seed ${seed}: ${key} was ${got}, expected one of ${[...values]}`);
        await put(s, a, key, 'after'); // and the next save puts it right
        assert.equal(await a.get(key), 'after');
      }
    }
  });
}
