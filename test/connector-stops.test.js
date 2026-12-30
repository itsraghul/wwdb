// Cuts the platform off at every point of a save. Slow, so it has its own file and runs alongside the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeShelf, ShelfBackend } from './fake-shelf.js';

const open = async (s, more = {}) => { const db = new ShelfBackend({ getToken: () => 'token', fetch: s.fetch, wait: async () => {}, ...more }); await db.connect('passphrase'); return db; };
const names = s => s.boxes.map(b => b.name.split(' ')[1]);

test('stopping at any request leaves either the old value or the new one, and the next save tidies up', async () => {
  const probe = fakeShelf(), p = await open(probe);
  await p.put('k', 'old');
  const start = probe.log.length;
  await p.put('k', 'new');
  const steps = probe.log.length - start;
  assert.ok(steps > 40);
  let now = Date.UTC(2026, 11, 29);
  const s = fakeShelf(), a = await open(s, { now: () => now, usage: { get: () => null, set() {} } });
  for (const trouble of ['drop', 'drop after', 500, 403]) for (let at = 0; at < steps; at += at > 4 && at < steps - 6 ? 9 : 1) {
    const old = `old ${trouble} ${at}`, next = `new ${trouble} ${at}`;
    await a.put('k', old);
    // From this request on, the platform is gone.
    s.fail(...Array(at).fill(null), ...Array(400).fill(trouble));
    const saved = await a.put('k', next).then(() => true, e => { assert.ok(e.code, String(e)); return /Nothing was saved/.test(e.message) ? false : null; });
    s.fail();
    const value = await a.get('k');
    assert.ok(value === old || value === next, `${trouble} at ${at}: ${value}`);
    if (saved !== null) assert.equal(value, saved ? next : old, `${trouble} at ${at}`);
    now += 25 * 3_600_000;
    await a.put('k', 'tidy');
    assert.equal(s.boxes.length, 2, `${trouble} at ${at}: ${names(s)}`);
  }
});
