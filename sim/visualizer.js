// A stand-in for the parts of the Visualizer API that WWDB uses, written from Visualizer's published
// description and source code. Facts, links and open points are in docs/apis/visualizer.md. Where they
// leave a choice, this picks the one hardest on a connector and says ASSUMED.
import { createSim, realClock, reply } from './kit.js';

const API = 'https://visualizer.coffee/api/';
const MINUTE = 60_000, DAY = 86_400_000;
const MONTH = 28 * DAY; // ASSUMED: the shortest month there is
const TIERS = {
  anonymous: { minute: 5, tenMinutes: 20, reads: 50, page: 10 },
  free: { minute: 10, tenMinutes: 50, reads: 200, page: 100, uploads: 10, history: MONTH },
  premium: { minute: 100, tenMinutes: 500, page: 100 },
};
// Flat JSON keys that are curves. They come back with espresso_ in front.
const CURVES = ['pressure', 'flow', 'weight', 'pressure_goal', 'flow_goal', 'temperature_basket', 'temperature_mix', 'temperature_goal'];
// Keys that make Visualizer read the file as another machine's format.
const OTHER_FORMATS = ['mill', 'brewFlow', 'datapoints', 'samples', 'profile_name', 'phases', 'stages'];

class Refused extends Error {
  constructor(status, error, more = {}, headers = {}) { super(error); Object.assign(this, { status, body: error && { error, ...more }, headers }); }
  reply() { return reply(this.status, this.body, this.headers); }
}
const unauthorized = () => new Refused(401, '', {}, { 'WWW-Authenticate': 'Bearer realm="Doorkeeper"' });
const outOfScope = () => new Refused(403, '', {}, { 'WWW-Authenticate': 'Bearer realm="Doorkeeper", error="insufficient_scope"' });
const notFound = () => new Refused(404, 'Shot not found');
const unreadable = why => new Refused(422, `Could not save the provided file. ${why}`);
const tooMany = (reason, wait) => new Refused(429, `Too many requests. ${reason}. Try again in ${wait} seconds.`, { retry_after: wait, upgrade_url: 'https://visualizer.coffee/premium' }, { 'Retry-After': String(wait) });
const REFUSALS = {
  401: unauthorized, 403: outOfScope, 404: notFound, 429: () => tooMany('Rate limit of 10 requests per minute reached', 30),
  503: () => new Refused(503, 'Shot storage temporarily unavailable. Please try again later.'),
};

function hash(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
}
const uuid = n => [0, 1, 2, 3].map(i => hash(`${i}:${n}`).toString(16).padStart(8, '0')).join('').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-4$3-a$4-$5');
const seconds = ms => Math.floor(ms / 1000);
const curve = (from, to, n = 40) => Array.from({ length: n }, (_, i) => Math.round((from + (to - from) * i / n) * 100) / 100);

function firstState(now) {
  const me = { id: uuid('me'), name: 'Sam Sample', public: false, premium: false, hideTimes: false }, other = uuid('other');
  const shot = (n, user, title, age, more) => ({
    id: uuid(n), user, title, start: now - age, created: now - age, updated: now - age, sha: `sample ${n}`,
    timeframe: curve(0, 28), data: { espresso_pressure: curve(2, 9), espresso_flow: curve(4, 1.8) }, ...more,
  });
  return {
    me, next: 10,
    shots: [
      shot(1, me.id, 'Blooming espresso', 3 * DAY), shot(2, me.id, 'Londinium', 5 * DAY), shot(3, me.id, 'my WWDB story', 6 * DAY),
      // Strangers' public shots, one of them named to fool a connector that is not really signed in.
      shot(4, other, 'Turbo shot', 60_000), shot(5, other, 'WWDB cover 00000bad', 120_000),
    ],
  };
}

export function visualizerSim({ clock = realClock, state, ...options } = {}) {
  let buckets = new Map(), asked = 0;

  // Fixed windows, each starting at a round time. A refused request still counts, except towards the day's reads.
  function hit(who, name, max, period, count = true) {
    const now = seconds(clock.now()), window = Math.floor(now / period), key = `${who}/${name}`;
    const b = buckets.get(key), used = (b?.window === window ? b.used : 0) + 1;
    if (count) buckets.set(key, { window, used });
    return { over: used > max, wait: (window + 1) * period - now, max, name };
  }
  function limit(who, tier, reading) {
    const all = [hit(who, 'minute', tier.minute, 60), hit(who, '10 minutes', tier.tenMinutes, 600)];
    if (reading && tier.reads) all.push(hit(who, 'day', tier.reads, 86_400, !all.some(x => x.over)));
    const worst = all.filter(x => x.over).sort((a, b) => b.wait - a.wait)[0];
    if (worst) throw tooMany(`Rate limit of ${worst.max} requests per ${worst.name} reached`, worst.wait);
  }

  const isPublic = (s, me) => (s.user === me.id ? me.public : true);
  function describe(s, me, signedIn, curves) {
    const empty = ['drink_tds', 'drink_ey', 'espresso_enjoyment', 'bean_weight', 'drink_weight', 'grinder_model', 'grinder_setting', 'bean_brand', 'bean_type', 'roast_date', 'roast_level', 'barista', 'bean_notes', 'espresso_notes'];
    const mine = s.user === me.id;
    return {
      id: s.id, duration: Number(s.timeframe.at(-1)), profile_title: s.title, user_id: s.user, ...Object.fromEntries(empty.map(k => [k, null])),
      ...(curves && signedIn && { timeframe: s.timeframe, data: s.data }),
      ...(!(mine && me.hideTimes) && { start_time: new Date(s.start).toISOString() }), // hidden even from the owner
      ...(!(mine && me.hideTimes && !signedIn) && { updated_at: seconds(s.updated) }),
      ...(isPublic(s, me) && { user_name: mine ? me.name : 'Someone Else' }), tags: [],
    };
  }

  function list(st, query, signedIn) {
    const { me } = st, tier = tierOf(me, signedIn), now = clock.now(), title = query.get('profile_title');
    if (title && !signedIn) throw new Refused(403, 'Sign in to search community shots.', { upgrade_url: 'https://visualizer.coffee/premium' });
    // Without a login this is the community list. ASSUMED: someone is always uploading, so it is never empty.
    let shots = signedIn ? st.shots.filter(s => s.user === me.id && (!tier.history || s.created >= now - tier.history)) : st.shots.filter(s => isPublic(s, me));
    if (title) shots = shots.filter(s => (s.title ?? '').toLowerCase().includes(title.toLowerCase()));
    asked++;
    const tie = s => hash(asked + s.id); // ASSUMED: nothing settles ties, so they change from one request to the next
    shots = [...shots].sort((a, b) => b.start - a.start || tie(a) - tie(b));
    const wanted = parseInt(query.get('items') ?? '', 10), size = Math.min(wanted > 0 ? wanted : 10, tier.page);
    const pages = Math.ceil(shots.length / size);
    let page = Math.max(1, parseInt(query.get('page') ?? '', 10) || 1);
    if (signedIn && pages) page = Math.min(page, pages); // past the end is the last page again
    const full = Boolean(query.get('full')) && signedIn;
    const data = shots.slice((page - 1) * size, page * size).map(s => (full ? describe(s, me, true, false)
      : { clock: seconds(s.start), id: s.id, updated_at: seconds(s.updated) }));
    return reply(200, { data, paging: { count: signedIn ? shots.length : null, page, limit: size, pages: signedIn ? pages : null }, user_id: signedIn ? me.id : null });
  }

  function upload(st, request) {
    if (!/application\/json/.test(request.headers.get('Content-Type') ?? '') || !request.body) throw new Refused(422, 'No shot file provided. Provide a file parameter with a multipart/form-data request or a JSON body with a valid JSON object.');
    let file;
    try { file = JSON.parse(request.body); } catch { throw unreadable('Could not parse the file.'); }
    // ASSUMED: only flat JSON is simulated.
    if (!request.body.startsWith('{') || OTHER_FORMATS.some(k => k in file) || !Array.isArray(file.elapsed) || !Array.isArray(file.pressure)) throw unreadable('Only flat JSON is simulated.');
    const data = Object.fromEntries(CURVES.filter(k => Array.isArray(file[k])).map(k => [`espresso_${k}`, file[k]]));
    if (!file.elapsed.length || !Object.values(data).some(c => c.length)) throw unreadable("Sha can't be blank");

    const now = clock.now(), { me } = st, sha = JSON.stringify(Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)));
    const fresh = { title: file.profile_title ?? null, start: Math.trunc(Number(file.timestamp) || 0) * 1000, updated: now, timeframe: file.elapsed, data };
    // The same curves are the same shot: a new name and start time, but the old upload date.
    const known = st.shots.find(s => s.user === me.id && s.sha === sha);
    if (known) { Object.assign(known, fresh); return reply(200, { id: known.id }); }
    st.uploads = (st.uploads ?? []).filter(t => t >= now - DAY); // ASSUMED: deleting a shot doesn't give its place back
    const { uploads: most } = tierOf(me, true);
    if (most && st.uploads.length >= most) throw unreadable(`You've reached your daily limit of ${most} shots. Please consider upgrading to a premium account.`);
    st.uploads.push(now);
    const shot = { id: uuid(st.next++), user: me.id, ...fresh, created: now, sha };
    st.shots.push(shot);
    return reply(200, { id: shot.id });
  }

  function change(st, request, sim) {
    const id = request.path.split('/').at(-1), shot = st.shots.find(s => s.id === id);
    if (!shot) throw notFound();
    if (shot.user !== st.me.id) throw new Refused(403, 'You are not authorized to perform this action');
    if (request.method === 'DELETE') { st.shots = st.shots.filter(s => s !== shot); return reply(200, { success: true }); }
    if (!/application\/json/.test(request.headers.get('Accept') ?? '')) throw new Refused(422, 'Request must be JSON.');
    let sent;
    try { sent = request.json().shot; } catch { throw new Refused(400, 'Invalid JSON'); }
    if (!sent || !('profile_title' in sent)) throw new Refused(400, 'param is missing or the value is empty or invalid: shot');
    shot.title = sent.profile_title; shot.updated = clock.now();
    return reply(200, describe(shot, st.me, true, !request.query.get('essentials')));
  }

  const tierOf = (me, signedIn) => TIERS[!signedIn ? 'anonymous' : me.premium ? 'premium' : 'free'];
  function route(request, sim) {
    const st = sim.state, { me } = st, path = request.path.replace(/^\/api\//, ''), reading = request.method === 'GET';
    const valid = !sim.revoked && request.headers.get('Authorization') === `Bearer ${sim.token}`;
    const shots = path === 'shots', one = /^shots\/([0-9a-f-]{36})$/.exec(path);
    // Reading shots needs no login. So a dead token, or one without `read`, is served as a stranger instead of refused.
    const signedIn = valid && (!(reading && (shots || one)) || sim.scopes.includes('read'));
    limit(signedIn ? 'user' : 'ip', tierOf(me, signedIn), reading);
    const need = (...scopes) => { if (!valid) throw unauthorized(); if (!scopes.some(s => sim.scopes.includes(s))) throw outOfScope(); };

    if (path === 'me' && reading) { need('read'); return reply(200, { id: me.id, name: me.name, public: me.public, premium: me.premium, avatar_url: 'https://www.gravatar.com/avatar/0.jpg' }); }
    if (shots && reading) return list(st, request.query, signedIn);
    if (path === 'shots/upload' && request.method === 'POST') { need('upload', 'write'); return upload(st, request); }
    if (one && reading) {
      const shot = st.shots.find(s => s.id === one[1]); // any shot of any age, private or not
      if (!shot) throw notFound();
      return reply(200, describe(shot, me, signedIn, !request.query.get('essentials')));
    }
    if (one && ['PATCH', 'DELETE'].includes(request.method)) { need('write'); return change(st, request); }
    throw new Refused(404, 'Not simulated');
  }

  const sim = createSim({
    name: 'Visualizer', serves: [API], clock, ...options, state: state ?? firstState(clock.now()),
    route: async (request, s) => { try { return route(request, s); } catch (e) { if (e instanceof Refused) return e.reply(); throw e; } },
    refuse: status => (REFUSALS[status]?.() ?? new Refused(status, 'Simulated trouble')).reply(),
    onState: () => { buckets = new Map(); },
    // What the owner would see on the site, hidden shots left out.
    view: st => st.shots.filter(s => s.user === st.me.id && (st.me.premium || s.created >= clock.now() - MONTH)).map(s => ({
      id: s.id, name: s.title ?? '', kind: 'shot',
      items: s.timeframe.map((t, i) => `${Number(t).toFixed(2)} s, ${s.data.espresso_pressure?.[i]} bar, ${s.data.espresso_flow?.[i]} ml/s`),
    })),
    // The site has no way to edit a curve. This is what damage in its storage would look like.
    tamper(st, kind, id) {
      const shot = st.shots.find(s => s.id === id), curves = shot && Object.values(shot.data), p = shot?.data.espresso_pressure;
      if (!p || p.length < 2) return false;
      if (kind === 'edit') p[p.length >> 1] = Math.round(p[p.length >> 1] * 100 + (p[p.length >> 1] > 7 ? -1 : 1)) / 100;
      else if (kind === 'remove') for (const c of [shot.timeframe, ...curves]) c.splice(c.length >> 1, 1);
      else if (kind === 'move') {
        const i = p.findIndex((v, n) => n && v !== p[n - 1]);
        if (i < 1) return false;
        for (const c of curves) [c[i - 1], c[i]] = [c[i], c[i - 1]];
      } else return false;
      return true;
    },
  });
  sim.scopes = ['read', 'write'];
  return sim;
}
