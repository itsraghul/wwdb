// A few seconds of scripts/soak.mjs. Run that for the long version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { soak, eventClock, installReplay, PLATFORMS, PASS } from '../scripts/soak.mjs';
import { openVault } from '../src/vault.js';

const DAYS = { lichess: 1, sheets: 6, trello: 1, calendar: 2, youtube: 3, forms: 2, ogs: 2, visualizer: 3, slides: 2, drive: 2, todoist: 2, habitica: 2, github: 2 };
for (const platform of Object.keys(PLATFORMS)) test(`${PLATFORMS[platform].title}: a short random run keeps every promise`, async () => {
  // The message of a failure says what went wrong. This says how to see it again.
  await soak({ platform, seed: 1, days: DAYS[platform] })
    .catch(e => { throw new Error(`${e.message}\nRepeat with: node scripts/soak.mjs --platform ${platform} --seed 1 --days ${DAYS[platform]} --trace`); });
});

test('windows that set up the same new database at once never lose a save', async () => {
  // Lichess takes several seconds, so it has only the step-by-step test below.
  for (const platform of ['sheets', 'trello', 'calendar', 'youtube', 'forms', 'ogs', 'visualizer', 'slides', 'drive', 'todoist', 'habitica', 'github']) await soak({ platform, seed: 3, races: true, days: 0 })
    .catch(e => { throw new Error(`${e.message}\nRepeat with: node scripts/soak.mjs --races --platform ${platform} --seed 3 --days 0 --trace`); });
});

// Two bugs the long version found, step by step. A save that had been confirmed was lost, because a slow window
// later deleted the cover it was saved under. `hold` may answer or delay a request in place of the simulator.
const scene = platform => {
  const p = PLATFORMS[platform], clock = eventClock(), sim = p.sim({ ...clock, sleep: () => clock.sleep(120) });
  let last = Promise.resolve();
  const inTurn = job => { const run = last.then(job); last = run.catch(() => {}); return run; };
  const window = hold => p.make(sim, { now: clock.now, wait: clock.sleep, fetch: async (url, o) => (await hold?.(String(url), o.method ?? 'GET')) ?? inTurn(() => sim.fetch(url, o)) });
  const enter = async db => { for (let i = 0; ; i++) try { return await db.connect(PASS); } catch (e) { if (i > 50) throw e; await clock.sleep(20_000); } };
  return { clock, window, enter, saved: async () => { const db = window(); return clock.run(db.connect(PASS).then(() => db.get('k'))); } };
};
const slowDown = () => new Response(JSON.stringify({ error: { code: 429, message: 'slow', errors: [{ reason: 'rateLimitExceeded' }] } }), { status: 429 });
const replayed = async run => { const restore = installReplay(1); try { await run(); } finally { restore(); } };

for (const platform of ['trello', 'calendar', 'youtube']) test(`${PLATFORMS[platform].title}: a third window that was held up does not delete the cover in use`, () => replayed(async () => {
  const { clock, window, enter, saved } = scene(platform), value = 'x'.repeat({ trello: 100, calendar: 8, youtube: 70 }[platform]);
  let inside = 0, renamed = false, reads = 0;
  const after = async (ms, giveUp = Infinity) => { const until = clock.now() + giveUp; while (inside ? clock.now() < inside + ms : clock.now() < until) await clock.sleep(500); };
  const a = window(async (_, method) => { if (/PUT|PATCH/.test(method) && !renamed) { renamed = true; await after(3000, 240_000); } }), b = window();
  const c = window((url, method) => method === 'GET' && /\/events\?|playlistItems|lists\/\w+\/cards/.test(url) && ++reads === (platform === 'calendar' ? 3 : 2) ? slowDown() : null);
  await clock.run(Promise.all([
    a.connect(PASS).catch(() => {}),
    enter(b).then(() => { inside = clock.now(); return b.put('k', value); }),
    after(4500).then(() => c.connect(PASS)).catch(() => {}),
  ]));
  assert.equal(await saved(), value);
}));

test('Lichess: a window that was held up does not hide what another one saved', () => replayed(async () => {
  const { clock, window, enter, saved } = scene('lichess');
  let slowed = false;
  const a = window((url, method) => {
    if (url.endsWith('import-pgn') && !slowed) { slowed = true; return slowDown(); }
    if (method === 'DELETE') throw new TypeError('Failed to fetch');
  }), b = window();
  await clock.run(Promise.all([a.connect(PASS).catch(() => {}), clock.sleep(60).then(() => enter(b)).then(() => b.put('k', 'precious'))]));
  assert.equal(await saved(), 'precious');
}));

test('the same seed gives exactly the same run', async () => {
  const run = async () => { const lines = [], { requests, end } = await soak({ platform: 'sheets', seed: 5, days: 3, trace: line => lines.push(line) }); return { lines, requests, end }; };
  assert.deepEqual(await run(), await run());
});

test('the repeatable encryption matches the real one, in both directions', async () => {
  const salt = new Uint8Array(16).fill(7), bytes = new TextEncoder().encode('Zanzibar');
  const real = await openVault('pass', salt), sealed = await real.seal(bytes, 'here'), name = await real.tabName('k');
  const restore = installReplay(1);
  let ours;
  try {
    const vault = await openVault('pass', salt);
    assert.deepEqual(await vault.open(sealed, 'here'), bytes);
    assert.equal(await vault.tabName('k'), name);
    await assert.rejects(vault.open(sealed, 'elsewhere'));
    ours = await vault.seal(bytes, 'here');
  } finally { restore(); }
  assert.deepEqual(await real.open(ours, 'here'), bytes);
});
