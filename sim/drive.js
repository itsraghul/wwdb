// A stand-in for the part of the Google Drive API that makes, finds, renames and bins folders. Facts, links
// and open points are in docs/apis/drive.md. Where the documentation leaves a choice, this picks the one
// hardest on a connector and says ASSUMED. It knows only the requests and fields listed below and refuses
// the rest with a 400, so a wrong call fails loudly here.
import { createSim, realClock, reply, seeded } from './kit.js';

const FOLDER = 'application/vnd.google-apps.folder', SHEET = 'application/vnd.google-apps.spreadsheet';
const DAY = 86_400_000, ROOT = 'root';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Refusals are thrown as ready-made responses.
const refusal = (code, reason, message, domain = 'global') => reply(code, { error: { code, message, errors: [{ message, domain, reason }] } });
const bad = (message, reason = 'badRequest') => { throw refusal(400, reason, message); };
const notFound = id => refusal(404, 'notFound', `File not found: ${id}.`);
// The documented ways Drive says "too fast".
export const TOO_FAST = [[403, 'userRateLimitExceeded'], [403, 'rateLimitExceeded'], [429, 'rateLimitExceeded']]
  .map(([code, reason]) => () => refusal(code, reason, 'Rate Limit Exceeded', 'usageLimits'));

// ---------- checking what was sent ----------
const text = v => typeof v === 'string', flag = v => typeof v === 'boolean';
const stamp = v => text(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const ids = v => Array.isArray(v) && v.length === 1 && text(v[0]); // "specifying multiple parents isn't supported"
const NEW = { name: text, mimeType: v => v === FOLDER, parents: ids, createdTime: stamp, modifiedTime: stamp };
const CHANGE = { name: text, trashed: flag, modifiedTime: stamp };

function bodyOf(request, shape) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) bad('Send the body as application/json');
  let body;
  try { body = request.json(); } catch { bad('Parse Error', 'parseError'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('Parse Error', 'parseError');
  for (const [name, value] of Object.entries(body)) {
    // No page says so. Programs that copy files to Drive report that only a new file can be given this date. ASSUMED refused, not ignored.
    if (name === 'createdTime' && shape === CHANGE) throw refusal(403, 'fieldNotWritable', 'The resource body includes fields which are not directly writable.');
    if (!Object.hasOwn(shape, name)) bad(`Invalid JSON payload received. Unknown name "${name}": Cannot find field.`);
    if (!shape[name](value)) bad(`Invalid value for: ${name}`, 'invalid');
  }
  return body;
}
function allow(query, ...names) {
  for (const name of query.keys()) if (!names.includes(name)) bad(`Invalid JSON payload received. Unknown name "${name}": Cannot bind query parameter.`);
}
// ASSUMED: a file can't be from the future, or changed before it was created. Both would be refused.
function checkDates({ createdTime, modifiedTime }, now) {
  if (createdTime > now || modifiedTime > now) bad('The date is in the future.', 'invalid');
  if (modifiedTime < createdTime) bad('modifiedTime is before createdTime.', 'invalid');
}

// ---------- the state ----------
const file = (id, name, mimeType, now, more) => ({ id, name, mimeType, parent: ROOT, byApp: true, ownedByMe: true, binned: false, createdTime: now, modifiedTime: now, ...more });
const firstState = now => ({ made: 0, files: [
  // The user's own things, which this app is not allowed to see.
  file('myOwnFolder', 'Holiday', FOLDER, now - 90 * DAY, { byApp: false }),
  file('myOwnPhoto', 'Goa.jpg', 'image/jpeg', now - 89 * DAY, { byApp: false, parent: 'myOwnFolder' }),
  file('myOwnEmpty', 'New folder (2)', FOLDER, now - 80 * DAY, { byApp: false, parent: 'myOwnFolder' }),
  // What the Sheets connector makes. Both connectors share one permission, so this app does see it.
  file('wwdbSpreadsheet', "World's Worst Database", SHEET, now - 30 * DAY),
] });

// ---------- answers ----------
// Field masks, such as nextPageToken,files(id,name).
const FILE_FIELDS = Object.fromEntries(['kind', 'id', 'name', 'mimeType', 'parents', 'trashed', 'explicitlyTrashed', 'ownedByMe', 'createdTime', 'modifiedTime'].map(name => [name, {}]));
const LIST_FIELDS = { kind: {}, nextPageToken: {}, incompleteSearch: {}, files: FILE_FIELDS };
function pick(value, mask, known) {
  let at = 0;
  const wrong = () => bad(`Invalid field selection ${mask}`, 'invalidParameter');
  const list = shape => {
    const into = {};
    do {
      const name = /^\w+/.exec(mask.slice(at))?.[0];
      if (!name || !Object.hasOwn(shape, name)) wrong();
      at += name.length;
      into[name] = {};
      if (mask[at] === '(') { at++; into[name] = list(shape[name]); if (mask[at++] !== ')') wrong(); }
    } while (mask[at] === ',' && ++at);
    return into;
  };
  const tree = list(known);
  if (at !== mask.length) wrong();
  const keep = (v, t) => Array.isArray(v) ? v.map(x => keep(x, t)) : !Object.keys(t).length ? v
    : Object.fromEntries(Object.keys(t).filter(k => v[k] !== undefined).map(k => [k, keep(v[k], t[k])]));
  return keep(value, tree);
}

// Drive's search language, for the terms this app could need. "and" and "or" can't be mixed without brackets here,
// because the documentation doesn't say which goes first.
function parseSearch(q, { trashed, folder }) {
  const TOKEN = /\s*(?:([()])|(and|or|not)\b|(trashed)\s*(!?=)\s*(true|false)|(mimeType|name)\s*(!?=|contains)\s*'((?:\\.|[^'\\])*)'|'((?:\\.|[^'\\])*)'\s+in\s+(parents|owners))\s*/y;
  const tokens = [], plain = s => s.replace(/\\(.)/g, '$1'), wrong = () => bad('Invalid Value', 'invalid');
  for (let at = 0; at < q.length; at = TOKEN.lastIndex) { TOKEN.lastIndex = at; const m = TOKEN.exec(q); if (!m) wrong(); tokens.push(m); }
  const next = word => tokens[0]?.[1] === word || tokens[0]?.[2] === word ? tokens.shift() : null;
  const one = () => {
    if (next('not')) { const test = one(); return f => !test(f); }
    if (next('(')) { const test = all(); if (!next(')')) wrong(); return test; }
    const m = tokens.shift();
    if (!m || m[1] || m[2]) wrong();
    const [, , , bin, sign, wanted, field, how, value, member, group] = m;
    if (bin) return f => (trashed(f) === (wanted === 'true')) === (sign === '=');
    if (group === 'owners') { if (member !== 'me') wrong(); return f => f.ownedByMe; }
    // ASSUMED: asking about a folder the app can't see is an error, even as one of several.
    if (group) { const id = plain(member); if (!folder(id)) throw notFound(''); return f => f.parent === id; }
    if (how !== 'contains') return f => (f[field] === plain(value)) === (how === '=');
    if (field !== 'name') wrong();
    return f => f.name.toLowerCase().startsWith(plain(value).toLowerCase()); // "only performs prefix matching"
  };
  const all = () => {
    const tests = [one()], word = ['and', 'or'].find(w => tokens[0]?.[2] === w);
    while (word && next(word)) tests.push(one());
    return word === 'or' ? f => tests.some(t => t(f)) : f => tests.every(t => t(f));
  };
  if (!q.trim()) return () => true;
  const test = all();
  if (tokens.length) wrong();
  return test;
}

// ---------- the simulator ----------
export function driveSim({ clock = realClock, state = firstState(clock.now()) } = {}) {
  const any = id => state.files.find(f => f.id === id), visible = id => state.files.find(f => f.byApp && f.id === id);
  const folder = id => { const f = visible(id); return f?.mimeType === FOLDER ? f : undefined; };
  // "either explicitly or from a trashed parent folder"
  const trashed = f => f.binned || (any(f.parent) ? trashed(any(f.parent)) : false);
  // ASSUMED: adding something to a folder changes the folder's modified date.
  const touch = f => { if (f) f.modifiedTime = clock.now(); };
  const date = ms => new Date(ms).toISOString(); // thousandths of a second, as Drive's answers show
  const show = f => ({ kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mimeType, trashed: trashed(f), explicitlyTrashed: f.binned, ownedByMe: f.ownedByMe,
    createdTime: date(f.createdTime), modifiedTime: date(f.modifiedTime), ...(visible(f.parent) && { parents: [f.parent] }) }); // ASSUMED: a parent the app can't see is left out

  function drive(request) {
    const { method, path, query } = request, id = path.split('/')[4], USUAL = 'kind,id,name,mimeType';
    const answer = f => reply(200, pick(show(f), query.get('fields') ?? USUAL, FILE_FIELDS));
    if (!id && method === 'POST') {
      allow(query, 'fields');
      pick({}, query.get('fields') ?? USUAL, FILE_FIELDS); // a bad mask must not leave a folder behind
      const body = bodyOf(request, NEW), now = clock.now(), random = seeded(++state.made);
      if (body.mimeType !== FOLDER) bad('This simulator makes folders only.');
      const [parent] = body.parents ?? [ROOT];
      if (parent !== ROOT && !folder(parent)) throw notFound(parent);
      const made = file('1' + Array.from({ length: 32 }, () => LETTERS[Math.floor(random() * 64)]).join(''), body.name ?? 'Untitled', FOLDER, now, { parent });
      for (const name of ['createdTime', 'modifiedTime']) if (body[name]) made[name] = Math.floor(Date.parse(body[name]));
      checkDates(made, now);
      state.files.push(made); // into the bin with it, if its folder is there
      touch(any(parent));
      return answer(made);
    }
    if (!id) {
      if (method !== 'GET') throw refusal(404, 'notFound', 'Not found');
      allow(query, 'q', 'fields', 'pageSize', 'pageToken', 'spaces');
      const size = Number(query.get('pageSize') ?? 100);
      if (!Number.isInteger(size) || size < 1) bad(`Invalid value '${query.get('pageSize')}' for pageSize.`, 'invalidParameter');
      // "items come back arbitrarily" without orderBy. Here in the order of their random ids.
      const all = state.files.filter(f => f.byApp).filter(parseSearch(query.get('q') ?? '', { trashed, folder })).sort((a, b) => (a.id < b.id ? -1 : 1));
      const { items, nextPageToken } = page(all, query, Math.min(size, 1000));
      return reply(200, pick({ kind: 'drive#fileList', incompleteSearch: false, nextPageToken, files: items.map(show) }, query.get('fields') ?? `kind,incompleteSearch,nextPageToken,files(${USUAL})`, LIST_FIELDS));
    }
    allow(query, 'fields');
    const found = visible(id);
    if (!found) throw notFound(id);
    if (method === 'GET') return answer(found);
    if (!found.ownedByMe) throw refusal(403, 'insufficientFilePermissions', 'The user does not have sufficient permissions for this file.');
    if (method === 'DELETE') {
      // "If the target is a folder, all descendants owned by the user are also deleted", seen by the app or not.
      const gone = f => { for (const child of state.files.filter(c => c.parent === f.id && c.ownedByMe)) gone(child); state.files.splice(state.files.indexOf(f), 1); };
      gone(found);
      return reply(204);
    }
    if (method !== 'PATCH') throw refusal(404, 'notFound', 'Not found');
    pick({}, query.get('fields') ?? USUAL, FILE_FIELDS);
    const body = bodyOf(request, CHANGE), now = clock.now();
    // "The modified date is set automatically if not provided in the resource body"
    const modifiedTime = body.modifiedTime ? Math.floor(Date.parse(body.modifiedTime)) : now;
    checkDates({ createdTime: found.createdTime, modifiedTime }, now);
    Object.assign(found, { modifiedTime }, body.name !== undefined && { name: body.name }, body.trashed !== undefined && { binned: body.trashed });
    return answer(found);
  }

  const inside = f => state.files.filter(c => c.parent === f.id);
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true });
  const sim = createSim({
    name: 'Google Drive', serves: [], state, clock, onState: next => { state = next; },
    async route(request, sim) {
      try {
        if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) throw refusal(401, 'authError', 'Invalid Credentials');
        // ASSUMED to be Google's usual wording.
        if (!sim.scopes.includes('https://www.googleapis.com/auth/drive.file')) throw refusal(403, 'insufficientPermissions', 'Insufficient Permission');
        if (/^\/drive\/v3\/files(\/[\w-]+)?$/.test(request.path)) return drive(request);
        throw refusal(404, 'notFound', 'Not found');
      } catch (e) { if (e instanceof Response) return e; throw e; }
    },
    refuse: status => status === 403 ? TOO_FAST[0]() : status === 429 ? TOO_FAST[2]() : refusal(status, 'backendError', 'Simulated trouble'),
    // The app's folders that are not inside another of its folders, with what a person sees in each.
    view: () => state.files.filter(f => f.byApp && f.mimeType === FOLDER && !trashed(f) && !folder(f.parent)).map(f => ({
      id: f.id, name: f.name, kind: 'folder',
      items: inside(f).filter(c => !trashed(c)).sort(byName).map(c => `${c.name}  created ${plainDate(c.createdTime)}, modified ${plainDate(c.modifiedTime)}`),
    })),
    tamper(s, kind, id) {
      const f = folder(id), items = f && !trashed(f) ? inside(f).filter(c => !c.binned).sort(byName) : [], at = items.length >> 1, item = items[at];
      if (!item) return false;
      if (kind === 'remove') { item.binned = true; touch(item); }
      else if (kind === 'move') { // swaps two names with a program that puts the modified dates back, so only the order is wrong
        if (items.length < 2) return false;
        const other = items[at - 1];
        [item.name, other.name] = [other.name, item.name];
      } else if (kind === 'edit') item.modifiedTime += item.modifiedTime / 1000 % 2 ? -1000 : 1000; // one second, by a program that can set dates
      else return false;
      touch(f);
      return true;
    },
  });
  sim.scopes = ['https://www.googleapis.com/auth/drive.file']; // what the user agreed to. Empty it to act out an unticked box
  // Other simulators use Drive as well. So of its addresses, this answers only searches for folders or inside one,
  // the folders it holds, and the plain address when it makes a folder. The Sheets connector makes its spreadsheet there too.
  sim.matches = (address, { body } = {}) => {
    const url = new URL(address), [, id] = /^\/drive\/v3\/files(?:\/([\w-]+))?$/.exec(url.pathname) ?? [null, null], q = url.searchParams.get('q');
    if (url.origin !== 'https://www.googleapis.com' || id === null) return false;
    if (id !== undefined) return state.files.some(f => f.id === id && f.mimeType === FOLDER);
    if (q === null) return body === undefined || String(body).includes(FOLDER);
    return q.includes(`'${FOLDER}'`) || / in parents\b/.test(q);
  };
  return sim;
}

const plainDate = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// "The service may return fewer than this value": the first page is at most half full, and the
// second is empty if there is more than one page can hold.
function page(all, query, size) {
  const asked = [...query].filter(([k]) => k !== 'pageToken').map(String).sort().join('&');
  const token = query.get('pageToken');
  let from = 0, number = 1;
  if (token !== null) {
    let given;
    try { given = JSON.parse(decodeURIComponent(token)); } catch { bad('Invalid Value', 'invalid'); }
    if (given.asked !== asked) bad('Invalid Value', 'invalid');
    ({ from, number } = given);
  }
  const count = number === 1 && all.length > 1 ? Math.min(size, Math.ceil(all.length / 2)) : number === 2 && all.length > size ? 0 : size;
  const to = from + count;
  return { items: all.slice(from, to), nextPageToken: to < all.length ? encodeURIComponent(JSON.stringify({ from: to, number: number + 1, asked })) : undefined };
}
