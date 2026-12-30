// How slow is each platform? Measured on the simulators, on a clock that needs no real time.
//
//   node scripts/benchmark.mjs                     writes docs/BENCHMARK.md
//   node scripts/benchmark.mjs --fill              also fills each platform to its limit and prints what happens
//   add --platform sheets for one platform, which only prints
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { virtualClock } from '../sim/kit.js';
import { inMemory } from '../src/usage.js';
import { PLATFORMS, PASS, DAY, HOUR, MINUTE, installReplay } from './soak.mjs';

const LATENCY = 120, GB = 1e9, YEAR = 365.25 * DAY;
const MIDNIGHT = Date.UTC(2027, 0, 4, 8); // midnight in California, where YouTube's day starts. Elsewhere any hour will do

// A value that makes the whole record exactly `bytes` long, the way WWDB counts it.
const valueOf = (key, bytes) => 'x'.repeat(bytes - JSON.stringify({ k: key, v: '' }).length);

function start(p) {
  const clock = virtualClock(MIDNIGHT), sim = p.sim({ ...clock, sleep: () => clock.sleep(LATENCY) }), usage = inMemory();
  const open = async (how = usage) => {
    const db = p.make(sim, { fetch: sim.fetch, now: clock.now, wait: clock.sleep, usage: how });
    await db.connect(PASS);
    return db;
  };
  const measure = async work => {
    const from = clock.now(), before = sim.log.length, result = await work();
    return { ms: clock.now() - from, requests: sim.log.length - before, result };
  };
  return { clock, sim, open, measure };
}
const records = (p, sim) => sim.view().filter(c => p.read(c.name)?.hash);
const piecesIn = (p, sim) => records(p, sim).reduce((n, c) => n + c.items.length, 0);

async function measure(p) {
  const { clock, sim, open, measure: time } = start(p), most = p.limits.recordBytes, m = {};
  m.setup = await time(() => open());
  m.open = await time(() => open());
  for (const [name, bytes] of [['small', 50], ['large', most]]) {
    // A new browser each time, on a day with nothing used yet.
    const fresh = async work => { clock.advance(DAY); const db = await open(inMemory()); return time(() => work(db)); };
    const value = valueOf('k', bytes), used = piecesIn(p, sim);
    m[name] = { save: await fresh(db => db.put('k', value)), pieces: piecesIn(p, sim) - used, read: await fresh(db => db.get('k')) };
    if (m[name].read.result !== value) throw new Error(`${p.title} did not return the same value`);
    m[name].remove = await fresh(db => db.delete('k'));
  }
  m.perDay = await bytesInADay(p);
  m.gigabyte = GB / most * m.large.save.ms;
  m.capped = GB / m.perDay * DAY;
  return m;
}

// The most one browser may save in a day: largest records first, then whatever still fits. It keeps
// saving the same record, because the total limit would stop it first on some platforms.
async function bytesInADay(p) {
  const { clock, open } = start(p), db = await open();
  clock.advance(DAY);
  let saved = 0, size = p.limits.recordBytes;
  const until = clock.now() + DAY - HOUR;
  while (size >= 20 && clock.now() < until) {
    try { await db.put('k', valueOf('k', size)); saved += size; }
    catch (e) { if (e.code !== 'limit') throw e; size -= Math.max(1, size >> 5); }
  }
  return saved;
}

// ---------- filling up ----------
async function fill(p, size) {
  const { clock, sim, open, measure: time } = start(p), usage = inMemory(), values = new Map();
  let db = await open(usage), refused = null, days = 0;
  for (let i = 0; !refused; i++) {
    const key = `f${i}`.padEnd(6, '_'), value = valueOf(key, size);
    for (let attempt = 0; ; attempt++) {
      try { await db.put(key, value); values.set(key, value); break; }
      catch (e) {
        // A daily limit goes away tomorrow. The total limit doesn't.
        if (attempt) { refused = e; break; }
        clock.advance(DAY); days++;
      }
    }
  }
  const bytes = values.size * size;
  clock.advance(DAY);
  db = await open(inMemory());
  const list = await time(() => db.list()), rows = list.result;
  const right = rows.filter(r => r.error === undefined && r.value === values.get(r.key)).length;
  // Full must not mean stuck: replacing and deleting still have to work.
  const attempt = async work => { clock.advance(DAY); const d = await open(inMemory()); return work(d).then(() => 'works', e => `${e.code}: ${e.message}`); };
  const [first, second] = values.keys();
  const replace = await attempt(d => d.put(first, values.get(first)));
  const remove = await attempt(d => d.delete(second)), again = await attempt(d => d.put(second, values.get(second)));
  return { size, records: values.size, bytes, days, code: refused.code, message: refused.message, list, rows: rows.length, right, replace, remove, again, requests: sim.log.length };
}

// ---------- words ----------
const number = n => Math.round(n).toLocaleString('en-US');
const duration = ms => ms < MINUTE ? `${(ms / 1000).toFixed(1)} s` : ms < HOUR ? `${(ms / MINUTE).toFixed(1)} min` : ms < DAY ? `${(ms / HOUR).toFixed(1)} h` : ms < YEAR ? `${(ms / DAY).toFixed(1)} days` : `${number(ms / YEAR)} years`;
const cost = m => `${number(m.requests)} / ${duration(m.ms)}`;

function report(rows) {
  const head = ['Platform', 'Set up', 'Save 50 B', 'Save the largest', 'Read 50 B', 'Read the largest', 'Delete the largest', 'Pieces per byte', '1 GB, nonstop', '1 GB, within WWDB’s daily caps'];
  const lines = rows.map(([p, m]) => [
    p.title, cost(m.setup), cost(m.small.save), `${number(p.limits.recordBytes)} B: ${cost(m.large.save)}`, cost(m.small.read), cost(m.large.read), cost(m.large.remove),
    `${(m.large.pieces / p.limits.recordBytes).toFixed(2)} ${p.piece}`, duration(m.gigabyte), `${duration(m.capped)} (${number(m.perDay)} B a day)`,
  ]);
  const row = cells => `| ${cells.join(' | ')} |`;
  return `# Benchmark

These numbers come from WWDB's simulators at an assumed ${LATENCY} ms a request, not from the real platforms, and were written by \`node scripts/benchmark.mjs\`. Each cell shows requests / time, with a new browser that is already connected. Slowest first, by the time to store 1 GB within the daily caps. The two 1 GB columns ignore each platform's total limit, which is far below 1 GB, and "pieces per byte" is for the largest record, encryption included.

${row(head)}
${row(head.map((_, i) => (i ? '---:' : '---')))}
${lines.map(row).join('\n')}
`;
}

const { values: o } = parseArgs({ options: { fill: { type: 'boolean' }, platform: { type: 'string' } } });
installReplay(1); // the same numbers every time
const chosen = Object.entries(PLATFORMS).filter(([name]) => !o.platform || name === o.platform), rows = [];
if (!chosen.length) throw new Error(`Choose one of ${Object.keys(PLATFORMS).join(', ')}`);
for (const [, p] of chosen) rows.push([p, await measure(p)]);
rows.sort(([, a], [, b]) => b.capped - a.capped || b.gigabyte - a.gigabyte);
const page = report(rows);
console.log(page);
if (!o.platform) writeFileSync(fileURLToPath(new URL('../docs/BENCHMARK.md', import.meta.url)), page);

if (o.fill) for (const [p] of rows) for (const [what, size] of [['largest', p.limits.recordBytes], ['tiny', 24]]) {
  const f = await fill(p, size);
  console.log(`${p.title}, ${what} records of ${size} B: ${number(f.records)} fitted (${number(f.bytes)} B) over ${f.days} days.
  Then "${f.code}": ${f.message}
  A new browser listed ${f.rows}, of which ${f.right} were right, in ${cost(f.list)}.
  Replacing one: ${f.replace}. Deleting one: ${f.remove}. Saving it again: ${f.again}.\n`);
}
