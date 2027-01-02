// A long random test of every connector against its simulator, checked against a model.
//
//   node scripts/soak.mjs                                          every platform, about a minute
//   node scripts/soak.mjs --platform trello --seed 7 --days 30     one run, repeated exactly
//   node scripts/soak.mjs --seeds 100-140 --jobs 5                 other seeds, five processes at a time
//   node scripts/soak.mjs --races --seeds 1-200                    only windows setting up a new database at once
//   node scripts/soak.mjs --cache                                  every window has a cache, and somebody edits that instead
//   add --trace to print every step of a run
//
// Two or three windows share one simulated account, and one of them may have a wrong clock. They
// save, read, delete, reconnect and sometimes erase everything, often at the same moment, while
// requests fail, tabs close halfway and somebody edits the stored pieces by hand. The model knows which values each record could hold, and anything else is a failure.
//
// It tests WWDB's logic. The simulators are not the real platforms.
import nodeCrypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { seeded } from '../sim/kit.js';
import { lichessSim } from '../sim/lichess.js';
import { sheetsSim } from '../sim/sheets.js';
import { trelloSim } from '../sim/trello.js';
import { calendarSim } from '../sim/calendar.js';
import { youtubeSim } from '../sim/youtube.js';
import { formsSim } from '../sim/forms.js';
import { ogsSim } from '../sim/ogs.js';
import { driveSim } from '../sim/drive.js';
import { visualizerSim } from '../sim/visualizer.js';
import { slidesSim } from '../sim/slides.js';
import { todoistSim } from '../sim/todoist.js';
import { habiticaSim, CLIENT as HABITICA_CLIENT } from '../sim/habitica.js';
import { githubSim } from '../sim/github.js';
import { PRACTICE_VIDEOS } from '../sim/practice-videos.js';
import { inMemory } from '../src/usage.js';
import { LichessBackend, LIMITS as LICHESS } from '../apps/lichess/src/lichess-backend.js';
import { SheetsBackend, LIMITS as SHEETS } from '../apps/sheets/src/sheets-backend.js';
import { TrelloBackend, LIMITS as TRELLO } from '../apps/trello/src/trello-backend.js';
import { CalendarBackend, LIMITS as CALENDAR } from '../apps/calendar/src/calendar-backend.js';
import { YouTubeBackend, LIMITS as YOUTUBE } from '../apps/youtube/src/youtube-backend.js';
import { FormsBackend, LIMITS as FORMS } from '../apps/forms/src/forms-backend.js';
import { DriveBackend, LIMITS as DRIVE } from '../apps/drive/src/drive-backend.js';
import { OgsBackend, LIMITS as OGS } from '../apps/ogs/src/ogs-backend.js';
import { VisualizerBackend, LIMITS as VISUALIZER } from '../apps/visualizer/src/visualizer-backend.js';
import { SlidesBackend, LIMITS as SLIDES } from '../apps/slides/src/slides-backend.js';
import { TodoistBackend, PROJECT as TODOIST_PROJECT, LIMITS as TODOIST } from '../apps/todoist/src/todoist-backend.js';
import { HabiticaBackend, LIMITS as HABITICA } from '../apps/habitica/src/habitica-backend.js';
import { GitHubBackend, LIMITS as GITHUB } from '../apps/github/src/github-backend.js';

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const PASS = 'Quagga battery staple', WORD = 'Zanzibar'; // WORD is in every key and value, so a leak is easy to spot

// ---------- time and chance that repeat exactly ----------

// Time that moves only when everything is waiting, so two windows overlap as they would in real life.
export function eventClock(start = Date.UTC(2026, 11, 29, 12)) {
  let t = start, order = 0;
  const waiting = [], turn = () => new Promise(r => setImmediate(r));
  return {
    now: () => t,
    advance(ms) { t += ms; },
    sleep: ms => new Promise(wake => { waiting.push({ at: t + Math.max(0, ms), order: order++, wake }); }),
    // Moves time forward until `work` has finished, waking one sleeper at a time.
    async run(work) {
      let done = false, stuck = 0;
      const finish = () => { done = true; };
      work.then(finish, finish);
      for (;;) {
        await turn();
        if (done) return work;
        if (!waiting.length) { if (++stuck > 1000) throw new Error('Everything stopped, but nothing is waiting for time to pass'); continue; }
        stuck = 0;
        const next = waiting.reduce((a, b) => (b.at < a.at || (b.at === a.at && b.order < a.order) ? b : a));
        waiting.splice(waiting.indexOf(next), 1);
        t = Math.max(t, next.at);
        next.wake();
      }
    },
  };
}

// The browser's own encryption finishes in a different order each time. This does the same sums at
// once, and takes its random numbers from the seed. test/soak.test.js checks it against the real one.
const stretched = new Map(); // passphrase stretching is slow by design, so each salt is done once
export function installReplay(seed) {
  const random = seeded(seed), real = { crypto: Object.getOwnPropertyDescriptor(globalThis, 'crypto'), random: Math.random };
  const subtle = {
    importKey: async (_, raw) => ({ raw: Buffer.from(raw) }),
    async deriveBits({ salt, iterations }, key, bits) {
      const id = `${key.raw.toString('hex')} ${Buffer.from(salt).toString('hex')} ${iterations} ${bits}`;
      if (!stretched.has(id)) stretched.set(id, nodeCrypto.pbkdf2Sync(key.raw, salt, iterations, bits / 8, 'sha256'));
      return stretched.get(id);
    },
    deriveKey: async ({ salt, info }, key) => ({ raw: Buffer.from(nodeCrypto.hkdfSync('sha256', key.raw, salt, info, 32)) }),
    sign: async (_, key, data) => nodeCrypto.createHmac('sha256', key.raw).update(data).digest(),
    async encrypt({ iv, additionalData }, key, data) {
      const c = nodeCrypto.createCipheriv('aes-256-gcm', key.raw, iv).setAAD(additionalData);
      return Buffer.concat([c.update(data), c.final(), c.getAuthTag()]);
    },
    async decrypt({ iv, additionalData }, key, data) {
      const d = nodeCrypto.createDecipheriv('aes-256-gcm', key.raw, iv).setAAD(additionalData).setAuthTag(data.slice(-16));
      return Buffer.concat([d.update(data.slice(0, -16)), d.final()]);
    },
  };
  const getRandomValues = array => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    return array;
  };
  Object.defineProperty(globalThis, 'crypto', { value: { subtle, getRandomValues }, configurable: true, writable: true });
  Math.random = random;
  return () => { Object.defineProperty(globalThis, 'crypto', real.crypto); Math.random = real.random; };
}

// ---------- the platforms ----------
// make     a connector, given { fetch, now, wait, ... }
// own      the user's own things, which must never change
// view     what is stored, if the simulator's own view() leaves some of it out
// spares   databases besides the one in use: { empty, unfinished, used }. Unfinished ones only hold pieces of a set-up
// commit   whether a request is the one that makes a save count, (method, url, body)
// busy     rounds a day
// rates    chances that one request goes wrong. A save takes 2 requests on one platform and 100 on another
// scarce   true if the platform itself allows only a few saves a day
// days, seeds   the default run
const pieces = /^WWDB (?:(writing) ([0-9a-f]{8}) ([0-9a-z]+)|(cover) ([0-9a-f]{8})|([0-9a-f]{24})-(\d+)-([0-9a-f]{8})-\d+)$/;
const readPiece = name => {
  const m = pieces.exec(name);
  return !m ? null : m[1] ? { writing: parseInt(m[3], 36) * 1000 } : m[4] ? { cover: m[5] } : { hash: m[6], save: Number(m[7]), copy: m[8] };
};
const readChapter = name => {
  const cover = /^WWDB cover ([0-9a-f]{8}) /.exec(name), setup = /^WWDB setup [0-9a-f]{8} ([0-9a-z]+)$/.exec(name), m = /^([0-9a-f]{24})-(\d+)-([0-9a-f]{8})-\d+of\d+$/.exec(name);
  return cover ? { cover: cover[1] } : setup ? { writing: parseInt(setup[1], 36) * 1000 } : m ? { hash: m[1], save: Number(m[2]), copy: m[3] } : null;
};
const GITHUB_BRANCH = /^refs\/heads\/wwdb-[0-9a-f]{16}-(writing_.+|cover_.+|[0-9a-f]{24}-.+)$/;
const HOLIDAY = '6'.repeat(24);
const withHoliday = s => { // a new simulated Trello has no boards, so give the user one
  const idList = '7'.repeat(24);
  s.state.boards.push({ id: HOLIDAY, name: 'Holiday', desc: 'Goa', closed: false, idOrganization: null, prefs: { permissionLevel: 'private' } });
  s.state.lists.push({ id: idList, name: 'Packing', closed: false, idBoard: HOLIDAY, pos: 1 });
  s.state.cards.push({ id: '8'.repeat(24), name: 'Sunscreen', desc: '', closed: false, idBoard: HOLIDAY, idList, idShort: 1, pos: 1 });
  return s;
};

export const PLATFORMS = {
  lichess: {
    title: 'Lichess', limits: LICHESS, piece: 'moves', busy: 5, rates: [0.03, 0.1, 0.25], days: 3, seeds: 5,
    sim: clock => lichessSim({ clock }),
    make: (s, o) => new LichessBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.studies.filter(x => !/^WWDB \d+$/.test(x.name)),
    read: readChapter,
    commit: (method, url) => url.endsWith('/import-pgn'),
    view: s => s.state.studies.filter(x => /^WWDB \d+$/.test(x.name)).flatMap(x => x.chapters),
  },
  sheets: {
    title: 'Google Sheets', limits: SHEETS, piece: 'cells', busy: 10, rates: [0.03, 0.1, 0.25], days: 40, seeds: 6,
    sim: clock => sheetsSim({ clock }),
    make: (s, o) => new SheetsBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.files.filter(f => !f.byApp),
    read: name => name.startsWith('cover ') ? { cover: name } : /^art-/.test(name) ? { hash: name, save: 1, copy: name } : null,
    commit: (method, url) => url.endsWith(':batchUpdate'),
    spares(s) {
      const files = s.state.files.filter(f => f.byApp && !f.trashed), empty = files.filter(f => !f.sheets.some(t => /^(art-|cover )/.test(t.title))).length;
      return { empty, unfinished: 0, used: files.length - empty - 1 };
    },
  },
  trello: {
    title: 'Trello', limits: TRELLO, piece: 'cards', busy: 4, rates: [0.002, 0.008, 0.03], days: 12, seeds: 6,
    sim: clock => withHoliday(trelloSim({ clock })),
    make: (s, o) => new TrelloBackend({ getToken: () => ({ key: 'sim-key', token: s.token }), ...o }),
    own: s => ['boards', 'lists', 'cards'].map(kind => s.state[kind].filter(x => (x.idBoard ?? x.id) === HOLIDAY)),
    read: readPiece,
    commit: method => method === 'PUT' || method === 'PATCH', // the rename
    spares(s) {
      // A closed board with nothing but unfinished lists is a delete that was cut off. It holds no data, so it counts as empty.
      const rest = s.state.boards.filter(b => b.id !== HOLIDAY).map(b => ({ closed: b.closed, lists: s.state.lists.filter(l => l.idBoard === b.id) }));
      const boards = rest.map(({ closed, lists }) => (closed && lists.every(l => l.name.startsWith('WWDB writing')) ? [] : lists));
      const empty = boards.filter(lists => !lists.length).length, unfinished = boards.filter(lists => lists.length && lists.every(l => l.name.startsWith('WWDB writing'))).length;
      return { empty, unfinished, used: boards.length - empty - unfinished - 1 };
    },
  },
  calendar: {
    title: 'Google Calendar', limits: CALENDAR, piece: 'meetings', busy: 4, rates: [0.002, 0.008, 0.03], days: 12, seeds: 8,
    sim: clock => calendarSim({ clock }),
    make: (s, o) => new CalendarBackend({ getToken: () => s.token, ...o }),
    own: s => [s.state.alerts, s.state.calendars.filter(c => !c.app)],
    read: readPiece,
    commit: method => method === 'PUT' || method === 'PATCH', // the rename
  },
  youtube: {
    title: 'YouTube', scarce: true, limits: YOUTUBE, piece: 'videos', busy: 3, rates: [0.004, 0.015, 0.05], days: 20, seeds: 6,
    sim: clock => youtubeSim({ clock, duplicates: false }),
    make: (s, o) => new YouTubeBackend({ alphabet: PRACTICE_VIDEOS, practice: true, getToken: () => s.token, ...o }),
    own: s => s.state.playlists.filter(p => !p.title.startsWith('WWDB')),
    read: readPiece,
    commit: method => method === 'PUT' || method === 'PATCH', // the rename
  },
  forms: {
    title: 'Google Forms', limits: FORMS, piece: 'questions', busy: 6, rates: [0.01, 0.04, 0.1], days: 12, seeds: 8,
    sim: clock => formsSim({ clock }),
    make: (s, o) => new FormsBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.files.filter(f => !f.byApp || !f.form),
    read: readPiece,
    commit: (method, url) => method === 'PATCH' && url.endsWith('fields=id,name'), // the rename, not a move to the bin
  },
  slides: {
    title: 'Google Slides', limits: SLIDES, piece: 'shapes', busy: 6, rates: [0.01, 0.04, 0.1], days: 12, seeds: 8,
    sim: clock => slidesSim({ clock }),
    make: (s, o) => new SlidesBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.files.filter(f => !f.byApp || !f.deck || !/^WWDB /.test(f.name)),
    read: readPiece,
    commit: (method, url) => method === 'PATCH' && url.endsWith('fields=id,name'), // the rename, not a move to the bin
  },
  ogs: {
    title: 'Online-Go', limits: OGS, piece: 'stones', busy: 4, rates: [0.01, 0.04, 0.1], days: 12, seeds: 8,
    sim: clock => ogsSim({ clock }),
    make: (s, o) => new OgsBackend({ getToken: () => s.token, ...o }),
    own(s) {
      const ours = new Set(s.state.collections.filter(c => /^WWDB /.test(c.name)).map(c => c.id));
      return [s.state.collections.filter(c => !ours.has(c.id)), s.state.games.filter(g => !ours.has(g.collection))];
    },
    // The name is the collection inside, if there is one. A full name at the top is an empty leftover that WWDB ignores.
    read: name => name.includes('/') || name.startsWith('WWDB writing') ? readPiece(name.split('/').at(-1)) : null,
    spares: s => ({ empty: s.state.collections.filter(c => !c.parent && /^WWDB (cover|[0-9a-f]{24}-)/.test(c.name)).length, unfinished: 0, used: 0 }),
    commit: (method, url, body) => url.endsWith('/collections') && JSON.parse(body).parent_id !== '0',
  },
  visualizer: { // long enough for shots to be renewed
    title: 'Visualizer', scarce: true, limits: VISUALIZER, piece: 'samples', busy: 3, rates: [0.01, 0.04, 0.1], days: 40, seeds: 6,
    sim: clock => visualizerSim({ clock }),
    make: (s, o) => new VisualizerBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.shots.filter(x => x.user !== s.state.me.id || !/^WWDB (writing|cover|[0-9a-f]{24}-)/.test(x.title)),
    read: readPiece,
    commit: method => method === 'PATCH', // the rename
  },
  drive: {
    title: 'Google Drive', limits: DRIVE, piece: 'folders', busy: 5, rates: [0.004, 0.015, 0.05], days: 12, seeds: 8,
    sim: clock => driveSim({ clock }),
    make: (s, o) => new DriveBackend({ getToken: () => s.token, ...o }),
    own: s => s.state.files.filter(f => !f.byApp || f.id === 'wwdbSpreadsheet'),
    read: readPiece,
    commit: (method, url) => method === 'PATCH' && url.endsWith('fields=id,name'), // the rename, not a move to the bin
  },
  todoist: {
    title: 'Todoist', limits: TODOIST, piece: 'chores', busy: 6, rates: [0.01, 0.04, 0.1], days: 12, seeds: 8,
    sim: clock => todoistSim({ clock }),
    make: (s, o) => new TodoistBackend({ getToken: () => s.token, ...o }),
    own(s) {
      const ours = new Set(s.state.projects.filter(p => p.name === TODOIST_PROJECT).map(p => p.id));
      // Nothing WWDB makes may send a notification.
      return [s.state.projects.filter(p => !ours.has(p.id)), ...['sections', 'tasks'].map(kind => s.state[kind].filter(x => !ours.has(x.project_id))), s.state.reminders];
    },
    read: readPiece,
    commit: (method, url, body) => method === 'POST' && body.includes('section_update'), // the rename
    spares(s) {
      const rest = s.state.projects.filter(p => p.name === TODOIST_PROJECT).map(p => s.state.sections.filter(x => x.project_id === p.id));
      const empty = rest.filter(x => !x.length).length, unfinished = rest.filter(x => x.length && x.every(y => y.name.startsWith('WWDB writing'))).length;
      return { empty, unfinished, used: rest.length - empty - unfinished - 1 };
    },
  },
  habitica: {
    title: 'Habitica', limits: HABITICA, piece: 'rewards', busy: 4, rates: [0.004, 0.015, 0.05], days: 12, seeds: 8,
    sim: clock => habiticaSim({ clock }),
    make: (s, o) => new HabiticaBackend({ client: HABITICA_CLIENT, getToken: () => s.token, ...o }),
    own(s) { // a reward of WWDB's that lost its tag would show up here
      const tags = s.state.tags.filter(t => t.challenge || !/^WWDB /.test(t.name)), ids = tags.map(t => t.id);
      return [tags, s.state.tasks.filter(t => !t.tags.length || t.tags.some(id => ids.includes(id)))];
    },
    // Rewards whose tag is gone count as an old unfinished save, so they have to be swept up too.
    view(s) {
      const ids = s.state.tags.map(t => t.id), loose = s.state.tasks.some(t => t.tags.length && !t.tags.some(id => ids.includes(id)));
      return [...s.view(), ...(loose ? [{ id: 'loose', name: 'WWDB writing 00000000 0' }] : [])];
    },
    read: readPiece,
    commit: (method, url, body) => method === 'PUT' && !/"WWDB writing /.test(body), // the rename, not the start of a delete
  },
  github: { // few branches to a page, so that every list has several
    title: 'GitHub', limits: GITHUB, piece: 'files', busy: 5, rates: [0.01, 0.04, 0.1], days: 12, seeds: 8,
    sim: clock => githubSim({ clock, limits: { page: 4 } }),
    make: (s, o) => new GitHubBackend({ repo: 'sim-user/wwdb-data', getToken: () => s.token, ...o }),
    own(s) {
      const [{ refs, ...repo }, ...others] = s.state.repos;
      return [Object.entries(refs).filter(([ref]) => !GITHUB_BRANCH.test(ref)), repo.private, repo.default_branch, others];
    },
    read: name => { const m = GITHUB_BRANCH.exec(`refs/heads/${name}`); return m && readPiece(`WWDB ${m[1].replaceAll('_', ' ')}`); },
    commit: (method, url, body) => method === 'POST' && url.endsWith('/git/refs') && !body.includes('-writing_'), // the branch with the final name
  },
};

// ---------- the model ----------
// Each record has the writes that could have decided its value. A write replaces every write that
// ended before it began. Two that overlapped may have landed in either order, so both stay, and so
// does a write whose reply was lost.
const ABSENT = 'nothing';
const text = value => (value === undefined ? ABSENT : JSON.stringify(value));

class Model {
  #tick = 0;
  keys = new Map();
  constructor(names) { for (const name of names) this.keys.set(name, { name, writes: [{ value: ABSENT, start: -1, end: -1, sure: true }], broken: false, readers: new Set() }); }

  begin(name, value) {
    const k = this.keys.get(name), w = { k, value, start: ++this.#tick, end: Infinity, sure: false };
    k.writes.push(w);
    for (const r of k.readers) { r.allowed.add(value); r.busy = true; }
    return w;
  }
  // outcome: 'done', 'nothing' if nothing can have changed, or 'unsure'
  end(w, outcome) {
    const { k } = w;
    w.end = ++this.#tick;
    if (outcome === 'nothing') k.writes = k.writes.filter(x => x !== w);
    if (outcome !== 'done') return;
    w.sure = true;
    k.writes = k.writes.filter(x => x === w || x.end > w.start);
    k.broken = false; // damage only happens while nothing is being written
  }
  look(name) {
    const k = this.keys.get(name);
    const r = { k, allowed: new Set(k.writes.map(w => w.value)), busy: k.writes.some(w => w.end === Infinity), doubt: k.broken || k.writes.some(w => !w.sure), broken: k.broken };
    k.readers.add(r);
    return r;
  }
  // Checks a value that was read. Once nothing is changing, one good look settles what it is.
  saw(r, value) {
    const { k } = r;
    k.readers.delete(r);
    if (!r.allowed.has(value)) return `${k.name} was ${value.slice(0, 80)}, but could only be ${[...r.allowed].map(v => v.slice(0, 80)).join(' or ') || 'an error, because it is damaged'}`;
    if (!r.busy) { k.writes = [{ value, start: this.#tick, end: this.#tick, sure: true }]; k.broken = false; }
    return null;
  }
  drop(r) { r.k.readers.delete(r); }
  damage(name) { Object.assign(this.keys.get(name), { writes: [], broken: true }); }
  settled(name) { const { writes, broken } = this.keys.get(name); return !broken && writes.length === 1 && writes[0].sure ? writes[0].value : null; }
}

// ---------- one run ----------
export class SoakFailure extends Error {}

// With `races`, each day is one new database that every window sets up at once, and there are no ordinary days.
export async function soak({ platform, seed, races = false, days = races ? 3 : PLATFORMS[platform].days, trace = () => {}, rounds = PLATFORMS[platform].busy, cache = false }) {
  const p = PLATFORMS[platform], restore = installReplay(seed * 7919 + 1);
  try { return await new Run(p, platform, seed, days, rounds, races, trace, cache).go(); } finally { restore(); }
}

class Run {
  constructor(p, platform, seed, days, rounds, races, trace, cache) {
    Object.assign(this, { p, platform, seed, days, asked: days, rounds, races, trace, cache, hadTrouble: false, day: 0, broke: null, stats: {}, titles: new Map(), counter: 0 });
    const random = seeded(seed), delay = seeded(seed + 1e6);
    this.random = random;
    this.pick = list => list[Math.floor(random() * list.length)];
    this.chance = x => random() < x;
    // Mostly quick, sometimes slow enough for another window to do a lot in between.
    this.lag = () => (delay() < 0.02 ? 1000 + delay() * 9000 : 20 + delay() * 200);
    this.clock = eventClock();
    this.sim = p.sim({ ...this.clock, sleep: () => this.clock.sleep(this.lag()) });
    this.mine = JSON.stringify(p.own(this.sim));
    this.names = Array.from({ length: 5 }, (_, i) => WORD + i);
    this.model = new Model(this.names);
    this.windows = Array.from({ length: !races && this.chance(0.5) ? 2 : 3 }, (_, i) => this.window('window ' + (i + 1)));
    if (this.chance(0.3)) this.windows[1].usage = this.windows[0].usage; // two tabs of the same browser
    else if (this.chance(0.5)) this.windows[1].skew = Math.round((random() - 0.5) * 40) * MINUTE;
    this.trouble = false;
    if (this.cache && this.chance(0.5)) { this.windows[1].cache = this.windows[0].cache; this.reopen(this.windows[1]); } // two tabs again
  }

  // ---------- windows ----------
  window(name) {
    const w = { name, usage: inMemory(), requests: 0, active: 0, writes: 0, cut: null, blip: false, late: null, ready: false, skew: 0, cache: this.cache ? new Map() : null };
    this.reopen(w);
    return w;
  }
  reopen(w) {
    w.cut = null; w.late = null; w.ready = false;
    w.db = this.p.make(this.sim, { now: () => this.clock.now() + w.skew, wait: this.clock.sleep, usage: w.usage, cache: w.cache, fetch: (url, o = {}) => this.fetch(w, url, o) });
  }
  async fetch(w, url, o) {
    w.requests++;
    if (++w.active > 1) this.fail(`${w.name} sent two requests at once`);
    const method = o.method ?? 'GET';
    if (method !== 'GET') w.writes++;
    this.readable(`${url} ${o.body ?? ''}`, 'A request');
    try {
      if (w.cut !== null && w.cut-- <= 0) { // the tab is closing: its last request may still arrive
        if (w.cut === -1 && this.chance(0.5)) await this.sim.fetch(url, o).catch(() => {});
        if (w.blip) w.cut = null; // or only this request was lost
        throw new TypeError('Failed to fetch');
      }
      if (w.late !== null && this.p.commit(method, String(url), o.body)) { w.cut = w.late; w.late = null; }
      const r = await this.sim.fetch(url, o);
      await this.clock.sleep(this.lag());
      return r;
    } finally { w.active--; }
  }
  readable(data, what) {
    for (const word of [WORD, Buffer.from(WORD).toString('hex'), 'Quagga']) if (data.includes(word) || (data.includes('%') && data.includes(encodeURIComponent(word)))) this.fail(`${what} contained the readable text "${word}"`);
  }

  // ---------- reporting ----------
  fail(message) { this.broke ??= message; }
  check() { if (this.broke) throw new SoakFailure(this.broke); }
  count(what, result) { const s = this.stats[what] ??= {}; s[result] = (s[result] ?? 0) + 1; }
  say(message) { this.trace(`day ${this.day} ${new Date(this.clock.now()).toISOString().slice(5, 19)} ${message}`); }

  // ---------- steps ----------
  // Which errors are fair? `solo` means no other window was working.
  fair(e, { solo, wasTrouble }, look = null) {
    if (!e.code || typeof e.code !== 'string' || e.name === 'DOMException') return `an unexpected ${e.stack}`;
    const { busy = false, doubt = false } = look ?? {};
    if (['damaged', 'unfinished', 'passphrase'].includes(e.code)) return busy || doubt ? null : `"${e.message}" although nothing was damaged`;
    if (wasTrouble || this.trouble) return null;
    if (!solo && /^Nothing was saved/.test(e.message)) return null; // refusing a save while another window works is safe
    if (e.code === 'limit') return !solo || this.p.scarce || /daily limit|a day (so Google|to go easy)/.test(e.message) ? null : `"${e.message}" with no trouble around`;
    if (e.code === 'conflict' || busy) return busy || doubt ? null : `"${e.message}" although no other window was near`;
    return `"${e.message}" with no trouble around`;
  }
  // Being told to connect first is fair for a window that isn't connected, or whose database was replaced.
  excused(w, ready, e) {
    if (!/set up again in another window|no longer in your Drive/.test(e.message)) return e.code === 'locked' && !(ready && w.ready); // or whose reconnection failed while this waited its turn
    w.ready = false;
    return true;
  }
  judge(what, problem) { if (problem) this.fail(`${what}: ${problem}`); }

  async connect(w, ctx) {
    const looks = this.names.map(n => this.model.look(n));
    try { await w.db.connect(PASS); w.ready = true; this.count('connect', 'ok'); this.say(`${w.name} connected`); return true; }
    catch (e) {
      w.ready = false;
      this.count('connect', `${e.code ?? 'crash'}${e.startOver ? ', offers to start over' : ''}`); this.say(`${w.name} could not connect: ${e.message}`);
      // Offering to start over means every record is out of reach. That is only fair if there may be none left.
      if (e.startOver) {
        const lost = looks.filter(l => !l.allowed.has(ABSENT)).map(l => l.k.name);
        if (lost.length) this.fail(`${w.name} was told "${e.message}", although ${lost.join(', ')} had been saved`);
        else if (ctx.solo && !ctx.wasTrouble || this.chance(0.3)) return this.startOver(w, ctx);
        return false;
      }
      // An erase or a start-over that was cut off can leave the Trello board closed, and WWDB asks a person to decide.
      if ((this.stats.erase || this.stats['start over']) && /board in Trello is closed/.test(e.message)) { this.reopenBoards(); return this.connect(w, ctx); }
      // While several windows set up at once, being told to try again is fair.
      if (!(['conflict', 'missing'].includes(e.code) && !ctx.solo)) this.judge(`${w.name} connect`, this.fair(e, ctx));
      return false;
    } finally { for (const l of looks) this.model.drop(l); }
  }
  // A person agrees to give up what is left. For the model that is an erase.
  async startOver(w, ctx) {
    const sent = w.writes, marks = this.names.map(n => this.model.begin(n, ABSENT));
    this.say(`${w.name} starts over`);
    try {
      await w.db.startOver(PASS);
      if (!ctx.solo && marks.some(m => m.k.writes.some(x => x !== m && x.sure && x.value !== ABSENT))) this.count('start over', 'deleted a save made in the meantime');
      for (const m of marks) this.model.end(m, 'done');
      w.ready = true;
      this.count('start over', 'ok'); this.say(`${w.name} started over`);
      return true;
    } catch (e) {
      const nothing = w.writes === sent || /nothing was deleted/.test(e.message);
      for (const m of marks) this.model.end(m, nothing ? 'nothing' : 'unsure');
      this.count('start over', `${e.code ?? 'crash'}${nothing ? '' : ', unsure'}`); this.say(`${w.name} could not start over: ${e.message}`);
      // Another window may have saved into what was being deleted. Alone, starting over has to work.
      if (!((e.startOver || ['conflict', 'missing'].includes(e.code)) && !ctx.solo)) this.judge(`${w.name} start over`, this.fair(e, ctx));
      return false;
    }
  }
  reopenBoards() {
    for (const b of this.sim.state.boards) b.closed = false;
    this.count('person', 'reopened a board'); this.say('somebody reopened the closed board');
  }
  value() {
    const n = ++this.counter, room = this.p.limits.recordBytes - 40, size = this.chance(0.1) ? room : this.chance(0.3) ? Math.floor(this.random() * Math.min(room, 400)) : 0;
    const plain = `${WORD} ${n}`.padEnd(size, 'x').slice(0, Math.max(size, 14));
    return this.pick([plain, plain, plain, [n, WORD], { [WORD]: n }, `${WORD} ${n} é😀`]);
  }
  async write(w, name, kind, ctx) {
    const value = kind === 'put' ? this.value() : undefined, before = this.model.settled(name), sent = w.writes, { ready } = w;
    const mark = this.model.begin(name, text(value));
    this.say(`${w.name} ${kind} ${name} ${kind === 'put' ? text(value).slice(0, 40) : ''}`);
    try {
      const r = kind === 'put' ? await w.db.put(name, value) : await w.db.delete(name);
      if (kind === 'delete' && before !== null && !ctx.pair && r !== (before !== ABSENT)) this.fail(`${w.name} delete ${name} answered ${r}, but the record was ${before.slice(0, 60)}`);
      this.model.end(mark, 'done');
      this.count(kind, r.warning ? 'ok, old copy left' : 'ok');
      this.say(`${w.name} ${kind} ${name} done${r.warning ? `. ${r.warning}` : ''}`);
      return true;
    } catch (e) {
      const nothing = w.writes === sent || /^Nothing was saved/.test(e.message);
      this.model.end(mark, nothing ? 'nothing' : 'unsure');
      this.count(kind, `${e.code ?? 'crash'}${nothing ? '' : ', unsure'}`);
      this.say(`${w.name} ${kind} ${name} failed${nothing ? '' : ' and may have landed'}: ${e.message}`);
      if (!this.excused(w, ready, e)) this.judge(`${w.name} ${kind} ${name}`, this.fair(e, ctx, { busy: ctx.pair }));
      return false;
    }
  }
  // For the model, erasing is deleting every record at once.
  async erase(w, ctx) {
    const { ready } = w, sent = w.writes, marks = this.names.map(n => this.model.begin(n, ABSENT));
    this.say(`${w.name} erase`);
    try {
      await w.db.erase();
      for (const m of marks) this.model.end(m, 'done');
      w.ready = false;
      this.count('erase', 'ok'); this.say(`${w.name} erase done`);
    } catch (e) {
      const nothing = w.writes === sent || /^Nothing was deleted/.test(e.message);
      for (const m of marks) this.model.end(m, nothing ? 'nothing' : 'unsure');
      this.count('erase', `${e.code ?? 'crash'}${nothing ? '' : ', unsure'}`); this.say(`${w.name} erase failed: ${e.message}`);
      if (!this.excused(w, ready, e)) this.judge(`${w.name} erase`, this.fair(e, ctx, { busy: !ctx.solo }));
    }
  }
  async get(w, name, ctx) {
    const look = this.model.look(name), { ready } = w;
    try {
      const value = text(await w.db.get(name));
      this.say(`${w.name} get ${name}: ${value.slice(0, 40)}`);
      this.count('get', 'ok');
      this.judge(`${w.name} get`, this.model.saw(look, value));
    } catch (e) {
      this.model.drop(look);
      this.count('get', e.code ?? 'crash'); this.say(`${w.name} get ${name} failed: ${e.message}`);
      if (!this.excused(w, ready, e)) this.judge(`${w.name} get ${name}`, this.fair(e, ctx, look));
    }
  }
  async list(w, ctx) {
    const { ready } = w, looks = new Map(this.names.map(n => [n, this.model.look(n)]));
    let rows;
    try { rows = await w.db.list(); }
    catch (e) {
      for (const l of looks.values()) this.model.drop(l);
      this.count('list', e.code ?? 'crash'); this.say(`${w.name} list failed: ${e.message}`);
      // One broken record must not hide the others, so only a write in progress excuses this.
      if (!this.excused(w, ready, e)) this.judge(`${w.name} list`, this.fair(e, ctx, { busy: [...looks.values()].some(l => l.busy) }));
      return;
    }
    this.count('list', 'ok');
    this.say(`${w.name} list: ${rows.map(r => r.error ? `${r.title.slice(0, 8)} ${r.code}` : `${r.key}=${text(r.value).slice(0, 24)}`).join(', ')}`);
    for (const row of rows) {
      const name = row.error === undefined ? row.key : this.titles.get(row.title), look = looks.get(name);
      if (row.error === undefined) this.titles.set(row.title, row.key);
      if (!look) { if (row.error === undefined) this.fail(`${w.name} list had ${row.key} twice, or a key nobody saved`); continue; }
      looks.delete(name);
      if (row.error === undefined) this.judge(`${w.name} list`, this.model.saw(look, text(row.value)));
      else if (!['damaged', 'conflict', 'unfinished', 'version'].includes(row.code)) this.fail(`${w.name} list showed a broken record with the code ${row.code}`);
      else { this.model.drop(look); this.judge(`${w.name} list, ${name}`, this.fair({ ...row, message: row.error }, ctx, look)); }
    }
    const unknown = rows.some(r => r.error !== undefined && !this.titles.has(r.title));
    for (const look of looks.values()) unknown ? this.model.drop(look) : this.judge(`${w.name} list`, this.model.saw(look, ABSENT));
  }

  // ---------- damage ----------
  // Everything WWDB has on the platform: { covers, saved: Map(hash -> copies), unfinished }.
  survey() {
    const covers = new Set(), saved = new Map(), unfinished = [];
    for (const c of this.p.view?.(this.sim) ?? this.sim.view()) {
      const r = this.p.read(c.name);
      if (r?.cover) covers.add(`${String(c.id).includes('/') ? c.id.split('/')[0] : ''} ${r.cover}`);
      else if (r?.writing) unfinished.push(r.writing);
      else if (r?.hash) saved.set(r.hash, [...saved.get(r.hash) ?? [], { ...r, id: c.id }]);
    }
    return { covers, saved, unfinished };
  }
  // Swaps, cuts and edits what a cache holds. No read may ever show it.
  spoilCache() {
    const { cache } = this.pick(this.windows), names = [...cache.keys()];
    if (!names.length) return;
    const name = this.pick(names), text = cache.get(name), kind = this.pick(['swap', 'cut', 'edit']);
    cache.set(name, kind === 'swap' ? cache.get(this.pick(names)) : kind === 'cut' ? text.slice(0, 40) : (text[0] === 'A' ? 'B' : 'A') + text.slice(1));
    this.count('cache', kind); this.say(`somebody spoiled a cache entry (${kind})`);
  }
  damage() {
    if (this.cache) return this.spoilCache();
    // Never twice on one record: the same edit made twice can cancel itself out.
    const { saved } = this.survey(), known = [...saved].filter(([hash]) => this.titles.has(hash) && !this.model.keys.get(this.titles.get(hash)).broken);
    if (!known.length) return;
    const [hash, copies] = this.pick(known), copy = this.pick(copies), kind = this.pick(['move', 'remove', 'edit']), name = this.titles.get(hash);
    if (!this.sim.tamper(kind, copy.id)) return;
    const shows = copy.save === Math.max(...copies.map(c => c.save)); // an older copy is never read
    if (shows) this.model.damage(name);
    this.count('damage', shows ? kind : 'old copy'); this.say(`somebody damaged ${name} (${kind}${shows ? '' : ', an old copy'})`);
  }
  async damageCover() {
    this.calm();
    const cover = this.sim.view().find(c => this.p.read(c.name)?.cover), kept = JSON.stringify(this.sim.state), kind = this.pick(['move', 'remove', 'edit']);
    if (!cover || !this.sim.tamper(kind, cover.id)) return;
    const w = this.window('a new browser');
    const e = await this.clock.run(w.db.connect(PASS).then(() => null, e => e));
    this.count('damage', `cover ${kind}`); this.say(`somebody damaged the cover (${kind}). A new browser said: ${e?.message}`);
    if (!e) this.fail(`a damaged cover (${kind}) was accepted`);
    else if (!['damaged', 'passphrase'].includes(e.code) && !(e.code === 'limit' && this.p.scarce)) this.fail(`a damaged cover (${kind}) gave ${e.code}: ${e.message}`);
    // Either they give up and start over, or they put the cover back. YouTube may not have the units left to start over today.
    if (e?.startOver && this.chance(0.4)) {
      if (await this.clock.run(this.startOver(w, { solo: true, wasTrouble: false }))) return;
      if (!this.p.scarce) this.fail('starting over did not work');
    }
    this.sim.state = JSON.parse(kept); this.say('they put the cover back');
  }

  // ---------- a day ----------
  calm() { this.sim.chaos(null); this.trouble = false; }
  stir(options) { this.sim.chaos({ seed: Math.floor(this.random() * 1e9), ...options }); this.trouble = this.hadTrouble = true; }
  // A tab closes or loses one request: near the start, anywhere, or just after a save or a cover counts.
  lose(w) {
    const when = this.pick(['start', 'any', 'late', 'late']), n = Math.floor(this.random() * { start: 8, any: 150, late: 5 }[when]);
    if (when === 'late') w.late = n; else w.cut = n;
    w.blip = this.chance(0.5); this.hadTrouble = true;
    this.say(`${w.name} will ${w.blip ? 'lose a request' : 'close'} soon`);
  }
  lost(w) { this.count('window', w.blip ? 'lost a request' : 'closed'); if (!w.blip) this.reopen(w); w.cut = w.late = null; }
  async round() {
    if (this.chance(0.07)) this.damage();
    if (this.chance(0.015)) await this.damageCover();
    if (this.chance(0.45)) this.stir({ rate: this.pick(this.p.rates) }); else this.calm();
    // Who does what. Half of the shared rounds are about one record.
    const several = this.chance(0.5), same = several && this.chance(0.5) ? this.pick(this.names) : null, plan = [];
    for (const w of several ? this.windows : [this.pick(this.windows)]) {
      const steps = this.chance(0.2) ? 2 : 1; // two clicks in one window have to queue
      for (let i = 0; i < steps; i++) {
        const dice = this.random(), kind = dice < 0.47 ? 'put' : dice < 0.72 ? 'get' : dice < 0.82 ? 'list' : dice < 0.93 ? 'delete' : dice < 0.99 ? 'connect' : 'erase';
        plan.push({ w, kind: !w.ready && this.chance(0.9) ? 'connect' : kind, name: same ?? this.pick(this.names), after: several ? this.random() * this.pick([100, 1500, 20_000]) : 0 });
      }
    }
    const lost = this.chance(0.25) ? plan[0].w : null;
    if (lost) this.lose(lost);
    const wasTrouble = this.trouble || lost !== null, solo = plan.length === 1;
    const work = plan.map(async x => {
      if (x.after) await this.clock.sleep(x.after);
      const ctx = { solo, wasTrouble, pair: plan.some(y => y !== x && y.name === x.name && ['put', 'delete'].includes(y.kind)) || plan.some(y => y !== x && y.kind === 'erase') };
      if (x.kind === 'connect') return this.connect(x.w, ctx);
      if (x.kind === 'list') return this.list(x.w, ctx);
      if (x.kind === 'erase') return this.erase(x.w, ctx);
      return x.kind === 'get' ? this.get(x.w, x.name, ctx) : this.write(x.w, x.name, x.kind, ctx);
    });
    await this.clock.run(Promise.all(work));
    if (lost) this.lost(lost);
    this.check();
  }

  // Trouble is over and a new browser looks at everything.
  async checkpoint() {
    this.calm();
    this.clock.advance(DAY);
    const w = this.window('a new browser'), ctx = { solo: true, wasTrouble: false };
    if (await this.clock.run(this.connect(w, ctx))) {
      await this.clock.run(this.list(w, ctx));
      for (const name of this.names) await this.clock.run(this.get(w, name, ctx));
      const { covers } = this.survey();
      if (covers.size !== 1) this.fail(`there are ${covers.size} covers`);
    }
    this.untouched();
    this.check();
  }
  // Every window sets up the same new database at once, and saves as soon as it gets in.
  async race() {
    if (this.chance(0.75)) this.stir({ rate: this.pick([...this.p.rates, 0.05, 0.1]), kinds: this.pick([[429], [429, 'drop', 'drop after'], ['drop after'], [429, 500, 'drop', 'drop after']]) });
    const lost = this.windows.filter(w => { this.reopen(w); return this.chance(0.3); });
    for (const w of lost) this.lose(w);
    const ctx = { solo: false, wasTrouble: this.trouble || lost.length > 0, pair: true }, spread = this.pick([50, 1500, 20_000, 120_000]);
    await this.clock.run(Promise.all(this.windows.map(async (w, n) => {
      await this.clock.sleep(this.random() * spread);
      for (let tries = 0; tries < 4 && !w.ready; tries++) {
        if (tries) await this.clock.sleep(this.random() * this.pick([2000, 60_000, 11 * MINUTE]));
        await this.connect(w, ctx);
      }
      for (let i = 0; w.ready && i < 2; i++) await this.write(w, this.names[this.chance(0.8) ? n : 0], 'put', ctx);
    })));
    for (const w of lost) this.lost(w);
    this.count('race', 'ok');
    this.check();
    await this.checkpoint();
  }
  async eraseAll() {
    this.calm();
    const w = this.window('a new browser'), ctx = { solo: true, wasTrouble: false };
    if (await this.clock.run(this.connect(w, ctx))) await this.clock.run(this.erase(w, ctx));
    const { covers, saved, unfinished } = this.survey();
    if (covers.size + saved.size + unfinished.length) this.fail(`erase left ${covers.size} covers, ${saved.size} records and ${unfinished.length} unfinished pieces behind`);
    this.untouched();
    this.check();
  }
  untouched() {
    if (JSON.stringify(this.p.own(this.sim)) !== this.mine) this.fail("the user's own things changed");
    this.readable(JSON.stringify(this.sim.state), 'The platform');
  }

  // One more save of each record must put everything right, and tidy up.
  async heal() {
    this.calm();
    const ctx = { solo: true, wasTrouble: false };
    let began;
    for (const name of this.names) {
      this.clock.advance(DAY);
      const w = this.pick(this.windows);
      for (let saved = false, attempt = 0; !saved; attempt++) {
        if (!w.ready && !await this.clock.run(this.connect(w, ctx))) this.fail(`${w.name} still cannot connect after the trouble stopped`);
        this.check();
        began = this.clock.now();
        saved = await this.clock.run(this.write(w, name, 'put', ctx));
        if (!saved && (w.ready || attempt)) this.fail(`a calm save of ${name} did not work`); // a window may be told to connect again once
        this.check();
      }
      this.check();
    }
    await this.checkpoint();
    const { saved, unfinished } = this.survey();
    const extra = [...saved.values()].filter(copies => new Set(copies.map(c => c.copy)).size > 1).length;
    if (saved.size !== this.names.length || extra) this.fail(`after saving every record again there are ${saved.size} records and ${extra} still have an old copy`);
    if (unfinished.some(t => t < began - DAY - HOUR)) this.fail('an unfinished save more than a day old was left behind');
    // A lost reply can leave an empty spreadsheet or board behind. WWDB leaves it, because it can't be sure whose it is.
    const { empty, unfinished: halves, used } = this.p.spares?.(this.sim) ?? { empty: 0, unfinished: 0, used: 0 };
    if (used > 0 || halves > 0 || (empty > 0 && !this.hadTrouble)) this.fail(`besides the database there are ${used} in use, ${halves} with pieces of an unfinished set-up and ${empty} empty`);
    if (empty > 0) this.count('spare', 'empty one left');
    this.count('heal', 'ok');
    this.check();
  }

  async go() {
    try {
      for (this.day = 1; this.races && this.day <= this.days; this.day++) { await this.race(); await this.eraseAll(); }
      if (this.races) this.days = 0;
      this.day = 0;
      await this.race();
      // Then everyone gets in.
      for (const w of this.windows) if (!w.ready) await this.clock.run(this.connect(w, { solo: true, wasTrouble: false }));
      for (this.day = 1; this.day <= this.days; this.day++) {
        for (let i = 0; i < this.rounds; i++) { await this.round(); this.clock.advance(this.random() * this.pick([MINUTE, 20 * MINUTE, 2 * HOUR])); }
        this.untouched();
        if (this.day % 12 === 0) await this.heal(); else if (this.day % 3 === 0) await this.checkpoint();
        this.check();
        this.clock.advance(DAY - this.clock.now() % DAY + this.random() * 12 * HOUR);
      }
      await this.heal();
      await this.eraseAll();
    } catch (e) {
      const failure = e instanceof SoakFailure ? e : new SoakFailure(`the test itself stopped: ${e.stack}`);
      throw Object.assign(failure, { platform: this.platform, seed: this.seed, days: this.asked, races: this.races, cache: this.cache, day: this.day, stats: this.stats });
    }
    return { platform: this.platform, seed: this.seed, days: this.asked, races: this.races, cache: this.cache, windows: this.windows.length, requests: this.sim.log.length, end: this.clock.now(), stats: this.stats };
  }
}

// ---------- running many ----------
const replay = r => `node scripts/soak.mjs --platform ${r.platform} --seed ${r.seed} --days ${r.days}${r.races ? ' --races' : ''}${r.cache ? ' --cache' : ''}`;

async function main() {
  const { values: o } = parseArgs({ options: { platform: { type: 'string' }, seed: { type: 'string' }, seeds: { type: 'string' }, days: { type: 'string' }, trace: { type: 'boolean' }, json: { type: 'boolean' }, races: { type: 'boolean', default: false }, cache: { type: 'boolean', default: false }, jobs: { type: 'string', default: '3' } } });
  if (o.platform && !PLATFORMS[o.platform]) throw new Error(`Choose one of ${Object.keys(PLATFORMS).join(', ')}`);
  if (o.seed && !o.platform) throw new Error('A seed needs a --platform');
  const days = o.days === undefined ? undefined : Number(o.days);

  if (o.seed) { // one run, in this process
    const started = Date.now();
    const r = await soak({ platform: o.platform, seed: Number(o.seed), races: o.races, cache: o.cache, ...(days !== undefined && { days }), trace: o.trace ? console.log : undefined })
      .catch(e => { if (!(e instanceof SoakFailure)) throw e; return { ...e, failure: e.message }; });
    r.took = Date.now() - started;
    if (o.json) console.log(JSON.stringify(r));
    else console.log(r.failure ? `FAILED on day ${r.day}: ${r.failure}\nRepeat with: ${replay(r)} --trace` : `Passed: ${r.requests} requests over ${r.days} days, ${r.took} ms\n${table([r])}`);
    process.exitCode = r.failure ? 1 : 0;
    return;
  }

  const [from, to] = o.seeds?.split('-').map(Number) ?? [];
  const jobs = Object.entries(PLATFORMS).filter(([name]) => !o.platform || name === o.platform)
    .flatMap(([platform, p]) => Array.from({ length: from ? (to ?? from) - from + 1 : p.seeds }, (_, i) => ({ platform, seed: (from || 1) + i, races: o.races, cache: o.cache, days: days ?? (o.races ? 3 : p.days) })));
  const results = [], queue = [...jobs], started = Date.now();
  const worker = async () => {
    for (let job; (job = queue.shift());) {
      const r = await child(job);
      results.push(r);
      if (r.failure) console.log(`FAILED ${r.platform} seed ${r.seed}, day ${r.day}: ${r.failure}\n  Repeat with: ${replay(r)} --trace`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, Number(o.jobs)) }, worker)); // never more than five at a time
  const failed = results.filter(r => r.failure).length;
  console.log(`\n${table(results)}\n${results.length - failed} of ${results.length} runs passed in ${Math.round((Date.now() - started) / 1000)} seconds.`);
  process.exitCode = failed ? 1 : 0;
}

function child(job) {
  return new Promise(done => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '--json', '--platform', job.platform, '--seed', job.seed, '--days', job.days, ...(job.races ? ['--races'] : []), ...(job.cache ? ['--cache'] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
    c.on('close', () => { try { done(JSON.parse(out)); } catch { done({ ...job, day: '?', failure: `it did not finish. ${err.slice(-1500)}` }); } });
  });
}

function table(results) {
  const lines = [];
  for (const platform of Object.keys(PLATFORMS)) {
    const mine = results.filter(r => r.platform === platform), all = {};
    if (!mine.length) continue;
    for (const r of mine) for (const [what, outcomes] of Object.entries(r.stats ?? {})) for (const [k, n] of Object.entries(outcomes)) { all[what] ??= {}; all[what][k] = (all[what][k] ?? 0) + n; }
    const sum = key => mine.reduce((n, r) => n + (r[key] ?? 0), 0);
    lines.push(`${PLATFORMS[platform].title}: ${mine.length} seeds, ${sum('days')} ${mine[0].races ? 'extra races' : 'days'}, ${sum('requests')} requests, ${(sum('took') / 1000).toFixed(1)} s`);
    for (const [what, outcomes] of Object.entries(all)) lines.push(`  ${what.padEnd(10)} ${Object.entries(outcomes).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(' · ')}`);
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
