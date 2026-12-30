// A simulated Online Go Server: the parts of its SGF library that WWDB uses. Facts, sources and open
// questions are in docs/apis/ogs.md. OGS documents little of this, so where it leaves a choice,
// this picks the one hardest on a connector and says ASSUMED.
import { createSim, rateLimit, realClock, reply } from './kit.js';

const SITE = 'https://online-go.com', API = `${SITE}/api/v1/`;
const DAY = 86_400_000, HOUR = 3_600_000;
const LONGEST_NAME = 128; // ASSUMED, from OGS's puzzle collections

const no = (status, detail) => reply(status, { detail });
const page = status => reply(status, '<!doctype html><title>OGS</title>', { 'Content-Type': 'text/html; charset=utf-8' });
const signIn = () => reply(401, { detail: 'Authentication credentials were not provided.' }, { 'WWW-Authenticate': 'Token' });
// Retry-After is left out: OGS doesn't expose it to web pages. The sentence is ASSUMED to be Django REST framework's own.
const throttled = seconds => no(429, `Request was throttled. Expected available in ${seconds} second${seconds === 1 ? '' : 's'}.`);
const done = () => reply(200, ''); // ASSUMED: the site ignores what a change answers, so nothing is promised here
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

const firstState = now => ({
  user: { id: 4242, username: 'practice' }, next: 1000,
  collections: [ // the user's own work, which WWDB must never touch
    { id: 501, name: 'Tournament games', private: true, parent: null },
    { id: 502, name: 'Round robin', private: true, parent: 501 },
    { id: 503, name: 'Joseki to learn', private: false, parent: null },
  ],
  games: [
    { entry: 601, id: 90001, collection: null, created: now - 90 * DAY, sgf: '(;FF[4]GM[1]SZ[19]PB[Me]PW[Mum]RE[W+R];B[pd];W[dp];B[pp];W[dd])' },
    { entry: 602, id: 90002, collection: 502, created: now - 30 * DAY, sgf: '(;FF[4]GM[1]SZ[19]PB[Me]PW[Club champion]RE[B+0.5]C[Finally!];B[qd];W[dc];B[pq])' },
    { entry: 603, id: 90003, collection: 503, created: now - 20 * DAY, sgf: '(;FF[4]GM[1]SZ[19]PB[Black]PW[White]RE[?];B[pd](;W[qc])(;W[nc]))' },
  ],
});

const tag = (sgf, name) => new RegExp(`(?<![A-Z])${name}\\[([^\\]]*)\\]`).exec(sgf)?.[1] ?? '';
const time = t => new Date(t).toISOString();

// Rows exactly as wide as the site reads them.
function gameRow(g) {
  const result = tag(g.sgf, 'RE'), player = name => [0, name, 0, false];
  return [g.entry, g.id, g.collection, time(g.created), time(g.created), null, '', false, '', // ASSUMED: an upload's name stays empty
    ...player(tag(g.sgf, 'PB')), ...player(tag(g.sgf, 'PW')), !result.startsWith('B+'), !result.startsWith('W+'), result.slice(2) || '?', 'record'];
}

// Changes stones in the text of a game, the way someone would by downloading, editing and uploading it again.
function altered(sgf, kind) {
  const moves = [...sgf.matchAll(/;([BW])\[([a-s]{2})\]/g)], points = moves.map(m => m[2]);
  const middle = Math.floor(points.length / 2);
  if (points.length < 4) return null;
  if (kind === 'remove') points.pop();
  else if (kind === 'move') [points[middle], points[middle - 2]] = [points[middle - 2], points[middle]];
  else if (kind === 'edit') {
    const letters = 'abcdefghijklmnopqrs';
    points[middle] = [...letters].flatMap(x => [...letters].map(y => x + y)).find(p => !points.includes(p));
  } else return null;
  return sgf.slice(0, moves[0].index) + points.map((p, i) => `;${moves[i][1]}[${p}]`).join('') + ')';
}

// `limits` may be changed in tests. OGS publishes none: one SGF a second is from its developer, the rest is ASSUMED.
export function ogsSim({ clock = realClock, state = firstState(clock.now()), limits = {} } = {}) {
  const { sgfPerSecond = 1, perSecond = 2, uploadsPerHour = 60 } = limits;
  const sgfs = rateLimit(clock, sgfPerSecond, 1000), others = rateLimit(clock, perSecond, 1000), uploads = rateLimit(clock, uploadsPerHour, HOUR);
  const codes = new Map(); // logins that are half done

  const readJson = (request, names) => {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return null;
    let body;
    try { body = request.json(); } catch { return null; }
    return body && typeof body === 'object' && Object.keys(body).every(k => names.includes(k)) ? body : null;
  };
  const number = id => /^\d+$/.test(String(id)) ? Number(id) : NaN;

  async function login({ path, headers, form }, sim) {
    if (!/^application\/x-www-form-urlencoded\b/i.test(headers.get('content-type') ?? '')) return reply(400, { error: 'invalid_request' });
    const data = form();
    if (path === '/oauth2/revoke_token/') {
      if (!data.client_id) return reply(401, { error: 'invalid_client' });
      if (data.token === sim.token) sim.revoked = true;
      return reply(200, '');
    }
    const pending = codes.get(data.code);
    codes.delete(data.code); // a code works once
    if (data.grant_type !== 'authorization_code') return reply(400, { error: 'unsupported_grant_type' });
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.code_verifier ?? ''))));
    if (!pending || pending.redirect !== data.redirect_uri || pending.client !== data.client_id || pending.challenge !== challenge) return reply(400, { error: 'invalid_grant' });
    sim.revoked = false;
    return reply(200, { access_token: sim.token, token_type: 'Bearer', expires_in: 2_592_000, refresh_token: 'sim-refresh', scope: pending.scope });
  }

  function change(body, state) {
    const entries = body.delete_entries ?? [], collections = body.delete_collections ?? [];
    if (!Array.isArray(entries) || !Array.isArray(collections) || !entries.length === !collections.length) return no(400, 'Bad request');
    const games = entries.map(id => state.games.find(g => g.entry === number(id)));
    const folders = collections.map(id => state.collections.find(c => c.id === number(id)));
    if ([...games, ...folders].includes(undefined)) return no(404, 'Not found.'); // ASSUMED: nothing is deleted then
    state.games = state.games.filter(g => !games.includes(g));
    state.collections = state.collections.filter(c => !folders.includes(c));
    // ASSUMED: whatever a deleted collection held ends up in the Main Library, which isn't private.
    for (const c of folders) {
      for (const g of state.games) if (g.collection === c.id) g.collection = null;
      for (const x of state.collections) if (x.parent === c.id) x.parent = null;
    }
    return done();
  }

  async function route(request, sim) {
    const { method, path, headers, body } = request, { state } = sim;
    if (method === 'POST' && /^\/oauth2\/(token|revoke_token)\/$/.test(path)) return login(request, sim);
    if (!path.startsWith('/api/v1/')) return page(404);
    const place = path.slice('/api/v1/'.length), is = (verb, pattern) => method === verb && pattern.exec(place);
    let m;

    const wantsSgf = is('GET', /^games\/(\d+)\/sgf$/);
    if (!(wantsSgf ? sgfs : others).take()) return throttled(1);
    const auth = headers.get('Authorization'), me = !sim.revoked && auth === `Bearer ${sim.token}`;
    if (auth && !me) return signIn(); // ASSUMED: an ended token is answered like a missing one

    // Open to strangers, unless the game is in a private collection.
    if ((m = wantsSgf || is('GET', /^games\/(\d+)$/))) {
      const game = state.games.find(g => g.id === Number(m[1]));
      if (!game) return no(404, 'Not found.');
      if (!me && state.collections.find(c => c.id === game.collection)?.private) return no(403, 'You do not have permission to perform this action.');
      if (wantsSgf) return reply(200, game.sgf, { 'Content-Type': 'application/x-go-sgf; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${game.id}.sgf` });
      return reply(200, { id: game.id, name: '', creator: state.user.id, mode: 'demo', source: 'sgf', width: 19, height: 19, gamedata: { game_id: game.id, moves: [] } }); // really without the moves
    }

    if (!me) return signIn();
    if (is('GET', /^me\/$/)) return reply(200, { ...state.user });
    if ((m = is('POST', /^me\/games\/sgf\/(\d+)$/))) {
      if (!uploads.take()) return throttled(3600);
      let file;
      try { file = (await new Response(body, { headers: { 'Content-Type': headers.get('content-type') } }).formData()).get('file'); } catch { /* not a form */ }
      if (!file || typeof file === 'string' || !/\.sgf$/i.test(file.name)) return no(400, 'No SGF file was sent');
      const collection = Number(m[1]);
      if (collection && !state.collections.some(c => c.id === collection)) return no(404, 'Not found.');
      // OGS keeps any text at all, and gives it back unchanged.
      state.games.push({ entry: state.next++, id: 90_000 + state.next++, collection: collection || null, created: clock.now(), sgf: await file.text() });
      return done();
    }
    if (!(m = /^library\/(\d+)(\/collections)?$/.exec(place)) || Number(m[1]) !== state.user.id) return no(404, 'Not found.');
    if (method === 'GET' && !m[2]) {
      // The order is not documented. ASSUMED newest first, so nothing can rely on "the last one is mine".
      return reply(200, { collections: state.collections.map(c => [c.id, c.name, c.private, c.parent]).reverse(), games: state.games.map(gameRow).reverse() });
    }
    if (method !== 'POST') return no(405, `Method "${method}" not allowed.`);
    if (!m[2]) {
      const wanted = readJson(request, ['delete_entries', 'delete_collections']);
      return wanted ? change(wanted, state) : no(400, 'Bad request');
    }
    const made = readJson(request, ['parent_id', 'name', 'private']), parent = number(made?.parent_id);
    if (!made || typeof made.name !== 'string' || !made.name.trim() || made.name.length > LONGEST_NAME || ![0, 1].includes(made.private) || Number.isNaN(parent)) return no(400, 'Bad request');
    if (parent && !state.collections.some(c => c.id === parent)) return no(404, 'Not found.');
    if (state.collections.some(c => (c.parent ?? 0) === parent && c.name === made.name)) return no(400, 'That name is taken'); // ASSUMED
    state.collections.push({ id: state.next++, name: made.name, private: made.private === 1, parent: parent || null });
    return done();
  }

  const inside = (state, id) => state.collections.filter(c => c.parent === id);
  const sim = createSim({
    name: 'Online-Go', serves: [`${SITE}/`], route, state, clock,
    refuse: status => status === 401 ? signIn() : status === 429 ? throttled(60) : status >= 500 ? page(status) : no(status, 'Simulated trouble'),
    // One line for each collection at the top, written like the site's path: "outer/inner".
    view: state => inside(state, null).map(c => ({
      id: c.id, name: [c, ...inside(state, c.id)].map(x => x.name).join('/'), kind: 'collection',
      items: state.games.filter(g => g.collection === c.id).map(g => [...g.sgf.matchAll(/;([BW])\[(\w*)\]/g)].map(m => m[1] + m[2]).join(' ')),
    })),
    tamper(state, kind, id) {
      const game = state.games.find(g => g.collection === id && state.collections.some(c => c.id === id && c.name.startsWith('WWDB ')));
      const sgf = game && altered(game.sgf, kind);
      if (!sgf) return false;
      game.sgf = sgf;
      return true;
    },
  });

  // The shared kit turns a body into text, so a form with a file is written out here the way a browser sends it.
  const answer = sim.fetch;
  sim.fetch = async (url, options = {}) => {
    if (!(options.body instanceof FormData)) {
      const headers = new Headers(options.headers); // a browser labels a plain form by itself
      if (options.body instanceof URLSearchParams && !headers.has('content-type')) headers.set('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
      return answer(url, { ...options, headers });
    }
    const form = new Response(options.body), headers = new Headers(options.headers);
    headers.set('Content-Type', form.headers.get('content-type'));
    return answer(url, { ...options, headers, body: await form.text() });
  };

  // The user presses "Authorize" on the login page. Returns the address OGS sends them back to.
  sim.authorise = address => {
    const url = new URL(address), q = url.searchParams, back = new URL(q.get('redirect_uri'));
    if (url.href.split('?')[0] !== `${SITE}/oauth2/authorize/` || q.get('response_type') !== 'code' || !q.get('client_id') || q.get('code_challenge_method') !== 'S256') throw new Error('OGS would refuse this login');
    const code = `code${codes.size + 1}-${state.next}`;
    codes.set(code, { client: q.get('client_id'), redirect: q.get('redirect_uri'), challenge: q.get('code_challenge'), scope: q.get('scope') ?? 'read' });
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state'));
    return back.href;
  };
  return sim;
}
