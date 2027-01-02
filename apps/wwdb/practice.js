// Practice mode: simulated platforms in this page. Nothing here can reach the network.
import { plural } from './dom.js';
const NAME = 'wwdb-practice';
export const SPEED = 12; // a minute of waiting takes 5 seconds
export const LATENCY = 120; // what the simulators pretend each request takes

const pause = ms => new Promise(r => setTimeout(r, ms));

// A clock whose waits pass 12 times faster than they say. Work done by this computer counts in full.
export function fastClock({ speed = SPEED, skipped = 0, real = Date.now, sleep = pause } = {}) {
  return {
    now: () => Math.round(real() + skipped),
    async sleep(ms) { await sleep(ms / speed); skipped += ms - ms / speed; },
    skip(ms) { skipped += ms; },
    get skipped() { return skipped; },
  };
}

// Chances for each trouble switch. Platforms that need a request per piece get a lower one,
// or no save would ever finish.
const CHANCE = { lichess: 0.2, sheets: 0.25, forms: 0.1, trello: 0.005, calendar: 0.008, youtube: 0.01, ogs: 0.03, visualizer: 0.1, slides: 0.1, drive: 0.01, todoist: 0.08, habitica: 0.02, github: 0.05 };
export function troubleFor(id, { drops, slow, down }, seed) {
  if (down === id) return { seed, rate: 1, kinds: [503] };
  const kinds = [...(drops ? ['drop', 'drop after'] : []), ...(slow ? [429, 429] : [])];
  return kinds.length ? { seed, rate: CHANCE[id] * kinds.length / 2, kinds } : null;
}

// One tab at a time may write the saved copy.
let claimed;
const claim = () => claimed ??= new Promise(done => {
  if (!navigator.locks) return done(true);
  navigator.locks.request(NAME, { ifAvailable: true }, lock => { done(Boolean(lock)); return lock ? new Promise(() => {}) : undefined; }).catch(() => done(true));
});

async function shelf(mode, use) {
  const base = await new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('state');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const t = base.transaction('state', mode), r = use(t.objectStore('state'));
      t.oncomplete = () => resolve(r.result);
      t.onabort = t.onerror = () => reject(t.error);
    });
  } finally { base.close(); }
}

export async function openPractice() {
  const { createWorld } = await import('../../sim/world.js');
  const mine = await claim();
  let kept = null, note = mine ? '' : 'Practice mode is open in another tab. Changes made in this tab won’t be kept.';
  try { kept = await shelf('readonly', s => s.get('practice')); }
  catch { note = 'This browser won’t store practice data, so it will be gone after a reload.'; }

  let clock, world;
  const start = saved => { clock = fastClock({ skipped: saved?.skipped ?? 0 }); world = createWorld({ clock, state: saved?.world, latency: LATENCY }); };
  try { start(kept); }
  catch { kept = null; note = 'The saved practice data could not be read, so practice starts fresh.'; start(null); }
  const usage = kept?.usage ?? {}, totals = kept?.totals ?? {};

  let saving = null, again = false;
  const practice = {
    note, clock, totals,
    sim: id => world.sims[id],
    // Answers only simulated addresses, so a practice request can never leave this computer.
    fetch: id => async (url, options) => {
      const sim = world.sims[id];
      if (!sim.matches(url)) throw new Error('Practice mode blocked a request to a real address.');
      return sim.fetch(url, options);
    },
    usage: id => ({ get: () => usage[id] ?? null, set: v => { usage[id] = v; } }),
    trouble(settings) { Object.entries(world.sims).forEach(([id, sim], i) => sim.chaos(troubleFor(id, settings, Date.now() + i))); },
    // Keeps the simulated accounts for the next visit. No passphrase is ever part of this.
    async keep() {
      if (!mine) return;
      if (saving) { again = true; return saving; }
      saving = (async () => {
        do {
          again = false;
          await shelf('readwrite', s => s.put({ world: world.save(), skipped: clock.skipped, usage, totals }, 'practice')).catch(() => {});
        } while (again);
      })();
      await saving;
      saving = null;
    },
    async reset() {
      await saving;
      if (mine) await shelf('readwrite', s => s.delete('practice')).catch(() => {});
    },
  };
  return practice;
}

const spell = ms => ms >= 60_000 ? plural(Math.round(ms / 60_000), ['minute', 'minutes']) : plural(Math.max(1, Math.round(ms / 1000)), ['second', 'seconds']);
export const waitText = (name, ms, practice) => `${name} asked WWDB to slow down. Waiting ${spell(ms)}.`
  + (practice ? ` Practice waits are shortened, so this one takes about ${spell(ms / SPEED)}.` : '');
