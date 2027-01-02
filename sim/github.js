// A stand-in for the part of GitHub's REST API that reads a repository and writes raw Git objects. Facts, links
// and open points are in docs/apis/github.md. Where the documentation leaves a choice, this picks the one
// hardest on a connector and says ASSUMED. It knows only the requests and fields below and refuses the rest.
import { createSim, rateLimit, realClock, reply } from './kit.js';

const API = 'https://api.github.com', SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const SHA = /^[0-9a-f]{40}$/;
const KINDS = { 100644: 'blob', 100755: 'blob', 120000: 'blob', '040000': 'tree', 160000: 'commit' };
// What a web page may send and see, from GitHub's page on cross-origin requests. Accept needs no permission.
const MAY_SEND = ['accept', 'authorization', 'content-type', 'if-match', 'if-modified-since', 'if-none-match', 'if-unmodified-since', 'x-requested-with'];

const DOCS = 'https://docs.github.com/rest';
const refusal = (status, message, more) => reply(status, { message, ...more, documentation_url: DOCS, status: String(status) });
const no = (status, message, more) => { throw refusal(status, message, more); };
const invalid = (message, ...errors) => no(422, message, errors.length ? { errors } : undefined);
const notFound = () => no(404, 'Not Found');
// The two limits as their pages describe them. Both can be a 403 or a 429.
export const secondary = (status = 403, headers) => refusalWith(status, 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.', headers);
export const primary = (status, reset) => refusalWith(status, 'API rate limit exceeded for user ID 1.', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(reset / SECOND)) });
const refusalWith = (status, message, headers) => reply(status, { message, documentation_url: DOCS, status: String(status) }, headers);

// ---------- Git objects ----------
// Git's own hashes. Written out, because the browser's are not available at once.
function sha1(bytes) {
  const size = bytes.length, words = new Uint32Array(((size + 8 >> 6) + 1) * 16), w = new Uint32Array(80), turn = (x, n) => x << n | x >>> 32 - n;
  for (let i = 0; i < size; i++) words[i >> 2] |= bytes[i] << 24 - i % 4 * 8;
  words[size >> 2] |= 0x80 << 24 - size % 4 * 8;
  words[words.length - 2] = Math.floor(size / 2 ** 29); words[words.length - 1] = size << 3;
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  for (let at = 0; at < words.length; at += 16) {
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      w[i] = i < 16 ? words[at + i] : turn(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      const [f, k] = i < 20 ? [b & c | ~b & d, 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [b & c | b & d | c & d, 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      [a, b, c, d, e] = [turn(a, 5) + f + e + k + w[i] | 0, a, turn(b, 30), c, d];
    }
    [a, b, c, d, e].forEach((x, i) => { h[i] = h[i] + x | 0; });
  }
  return h.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
const utf8 = text => new TextEncoder().encode(text);
function hashOf(type, ...parts) {
  const all = parts.map(p => typeof p === 'string' ? utf8(p) : p), size = all.reduce((n, p) => n + p.length, 0), head = utf8(`${type} ${size}\0`);
  const whole = new Uint8Array(head.length + size);
  let at = 0;
  for (const p of [head, ...all]) { whole.set(p, at); at += p.length; }
  return sha1(whole);
}
const raw = sha => Uint8Array.from(sha.match(/../g), x => parseInt(x, 16));
const EMPTY = hashOf('blob', '');

// Objects are kept as short text, because a record is a thousand files: "mode path", then the hash unless the file is empty.
const packTree = entries => entries.map(({ mode, path, sha }) => `${mode} ${path}${sha === EMPTY ? '' : `\0${sha}`}`);
const openTree = lines => lines.map(line => { const [, mode, path, sha = EMPTY] = /^(\d{6}) ([^\0]*)(?:\0(.*))?$/.exec(line); return { path, mode, type: KINDS[mode], sha }; });
// Git's order: by bytes, with a slash after the name of a folder.
const gitOrder = (a, b) => { const key = e => e.path + (e.type === 'tree' ? '/' : ''); return key(a) < key(b) ? -1 : 1; };

function keep(repo, kind, sha, object, now) { repo[kind][sha] = { ...object, at: now }; return sha; }
const addBlob = (repo, content, now) => keep(repo, 'blobs', hashOf('blob', content), { content }, now);
function addTree(repo, entries, now) {
  const sorted = [...entries].sort(gitOrder);
  return keep(repo, 'trees', hashOf('tree', ...sorted.flatMap(e => [`${e.mode.replace(/^0/, '')} ${e.path}\0`, raw(e.sha)])), { files: packTree(sorted) }, now);
}
function addCommit(repo, { message, tree, parents = [], author, committer = author }, now) {
  const stamp = who => `${who.name} <${who.email}> ${Math.floor(Date.parse(who.date) / SECOND)} +0000`;
  const text = [`tree ${tree}`, ...parents.map(p => `parent ${p}`), `author ${stamp(author)}`, `committer ${stamp(committer)}`, '', message].join('\n');
  return keep(repo, 'commits', hashOf('commit', text), { message, tree, parents, author, committer }, now);
}

// ASSUMED: what no ref leads to is gone after an hour. GitHub says only that it may stay reachable.
function collect(repo, now) {
  const seen = new Set(), visit = sha => {
    if (seen.has(sha)) return;
    seen.add(sha);
    const commit = repo.commits[sha], tree = repo.trees[sha];
    if (commit) [commit.tree, ...commit.parents].forEach(visit);
    if (tree) { seen.add(EMPTY); for (const e of openTree(tree.files.filter(f => f.includes('\0')))) visit(e.sha); }
  };
  Object.values(repo.refs).forEach(visit);
  for (const kind of ['commits', 'trees', 'blobs']) for (const [sha, o] of Object.entries(repo[kind])) if (!seen.has(sha) && now - o.at > HOUR) delete repo[kind][sha];
}

// ---------- the state ----------
const ME = { name: 'Sim User', email: '1+sim-user@users.noreply.github.com' };
function newRepo(id, name, files, now, more) {
  const repo = { id, name, owner: 'sim-user', private: true, fork: false, archived: false, disabled: false, default_branch: 'main', refs: {}, blobs: {}, trees: {}, commits: {}, ...more };
  const date = new Date(now).toISOString(), tree = addTree(repo, files.map(([path, content, mode = '100644']) => ({ path, mode, type: 'blob', sha: addBlob(repo, content, now) })), now);
  repo.refs['refs/heads/main'] = addCommit(repo, { message: 'Initial commit', tree, author: { ...ME, date } }, now);
  return repo;
}
function firstState(now) {
  const wwdb = newRepo(101, 'wwdb-data', [['README.md', '# wwdb-data\n']], now - 90 * 24 * HOUR), app = newRepo(102, 'my-app', [['index.html', '<h1>Hi</h1>\n'], ['deploy.sh', 'echo deploying\n', '100755']], now - 400 * 24 * HOUR);
  // The user's own branches and a tag, in the same repository and close to WWDB's names.
  for (const ref of ['refs/heads/notes', 'refs/heads/wwdb', 'refs/heads/wwdb-ideas', 'refs/tags/wwdb-v1']) wwdb.refs[ref] = wwdb.refs['refs/heads/main'];
  // `allowed` lists the repositories the token was limited to.
  return { repos: [wwdb, app, newRepo(103, 'public-page', [['README.md', 'Hello\n']], now, { private: false })], allowed: [101] };
}

// ---------- checking what was sent ----------
const text = v => typeof v === 'string', list = v => Array.isArray(v), isSha = v => text(v) && SHA.test(v);
const person = v => v && typeof v === 'object' && text(v.name) && text(v.email) && Object.entries(v).every(([k, x]) => ['name', 'email', 'date'].includes(k) && text(x));
const BODIES = {
  blobs: [{ content: text }, { encoding: v => ['utf-8', 'base64'].includes(v) }],
  trees: [{ tree: list }, {}], // base_tree is real, but not simulated
  commits: [{ message: text, tree: isSha }, { parents: v => list(v) && v.every(isSha), author: person, committer: person }],
  refs: [{ ref: text, sha: isSha }, {}],
};
function bodyOf(request, [needs, may]) {
  let body;
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) no(415, 'Send the body as application/json'); // ASSUMED. Not documented
  try { body = JSON.parse(request.body); } catch { no(400, 'Problems parsing JSON'); }
  if (!body || typeof body !== 'object' || list(body)) no(400, 'Body should be a JSON object');
  for (const name of Object.keys(needs)) if (!Object.hasOwn(body, name)) invalid(`Invalid request.\n\n"${name}" wasn't supplied.`);
  for (const [name, value] of Object.entries(body)) {
    const check = needs[name] ?? may[name];
    if (!check) invalid(`Invalid request.\n\n"${name}" is not a permitted key.`);
    if (!check(value)) invalid(`Invalid request.\n\nFor '${name}', ${JSON.stringify(value)?.slice(0, 80)} is not valid.`);
  }
  return body;
}
function allow(query, ...names) { for (const name of query.keys()) if (!names.includes(name)) invalid(`Unknown parameter ${name}`); }

// What git check-ref-format refuses, and GitHub's own two rules.
function checkRef(ref) {
  const parts = ref.split('/'), name = parts.slice(2).join('/');
  if (parts[0] !== 'refs' || parts.length < 3) invalid('Reference name must start with \'refs/\' and contain at least two slashes.');
  const bad = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\.$/.test(ref) || parts.some(p => !p || p.startsWith('.') || p.endsWith('.lock')) || /^[0-9a-f]{40}$/i.test(name) || name.startsWith('refs/');
  if (bad) invalid(`${ref} is not a valid ref name.`);
}

// ---------- the simulator ----------
// `limits` may be lowered in tests. `retryAfter` makes that header visible, as it is outside a browser.
export function githubSim({ clock = realClock, state = firstState(clock.now()), limits = {}, retryAfter = false } = {}) {
  const { perHour = 5000, pointsPerMinute = 900, contentPerMinute = 80, contentPerHour = 500, page: PAGE = 30, treeEntries = 100_000 } = limits;
  const points = rateLimit(clock, pointsPerMinute, MINUTE), minute = rateLimit(clock, contentPerMinute, MINUTE), hour = rateLimit(clock, contentPerHour, HOUR);
  let window = { ends: 0, used: 0 }, refused = 0, collected = -Infinity;
  const now = () => clock.now();
  const tidy = () => { if (now() - collected > HOUR) { state.repos.forEach(r => collect(r, now())); collected = now(); } };

  function meter(method) {
    const status = () => (refused++ % 2 ? 429 : 403), wait = retryAfter ? { 'retry-after': '60' } : undefined;
    if (now() >= window.ends) window = { ends: now() + HOUR, used: 0 };
    if (window.used >= perHour) throw primary(status(), window.ends);
    for (let i = 0; i < (method === 'GET' ? 1 : 5); i++) if (!points.take()) throw secondary(status(), wait);
    if (method === 'POST' && !(minute.take() && hour.take())) throw secondary(status(), wait);
    window.used++;
  }

  const at = (repo, path) => `${API}/repos/${repo.owner}/${repo.name}/git/${path}`;
  const showRef = (repo, ref) => ({ ref, node_id: `REF_${repo.id}_${ref}`, url: at(repo, ref), object: { type: 'commit', sha: repo.refs[ref], url: at(repo, `commits/${repo.refs[ref]}`) } });
  const showCommit = (repo, sha) => {
    const { message, tree, parents, author, committer } = repo.commits[sha];
    return { sha, node_id: `C_${sha}`, url: at(repo, `commits/${sha}`), html_url: `https://github.com/${repo.owner}/${repo.name}/commit/${sha}`, author, committer, message, tree: { sha: tree, url: at(repo, `trees/${tree}`) }, parents: parents.map(sha => ({ sha, url: at(repo, `commits/${sha}`) })), verification: { verified: false, reason: 'unsigned', signature: null, payload: null, verified_at: null } };
  };
  const showTree = (repo, sha) => {
    const entries = openTree(repo.trees[sha].files);
    // ASSUMED: in no promised order, so here the last file comes first.
    return { sha, url: at(repo, `trees/${sha}`), tree: entries.slice(0, treeEntries).reverse().map(e => ({ ...e, ...(e.type === 'blob' && { size: utf8(repo.blobs[e.sha].content).length }), url: at(repo, `${e.type}s/${e.sha}`) })), truncated: entries.length > treeEntries };
  };
  const showRepo = r => ({
    id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, owner: { login: r.owner }, private: r.private, visibility: r.private ? 'private' : 'public', fork: r.fork, archived: r.archived, disabled: r.disabled,
    default_branch: r.default_branch, html_url: `https://github.com/${r.owner}/${r.name}`, url: `${API}/repos/${r.owner}/${r.name}`, permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
  });

  const POST = {
    blobs(repo, { content, encoding = 'utf-8' }) {
      const sha = addBlob(repo, encoding === 'base64' ? atob(content) : content, now());
      return { sha, url: at(repo, `blobs/${sha}`) };
    },
    trees(repo, { tree }) {
      if (!tree.length) invalid('Invalid tree info');
      const seen = new Set();
      for (const e of tree) {
        if (!e || typeof e !== 'object' || Object.keys(e).some(k => !['path', 'mode', 'type', 'sha'].includes(k))) invalid('Invalid tree info'); // `content` is real, but not simulated
        if (!text(e.path) || !e.path || /[/\0]/.test(e.path) || ['.', '..', '.git'].includes(e.path.toLowerCase())) invalid('tree.path contains a malformed path component'); // nested paths are real, but not simulated
        if (!Object.hasOwn(KINDS, e.mode) || typeof e.mode !== 'string') invalid(`Must supply a valid tree.mode`);
        if (e.type !== KINDS[e.mode]) invalid(`tree.type does not fit the mode ${e.mode}`);
        if (!isSha(e.sha) || !repo[`${e.type}s`][e.sha]) invalid(`tree.sha ${e.sha} is not a valid ${e.type}`);
        if (seen.has(e.path)) invalid(`tree contains duplicate file entries`);
        seen.add(e.path);
      }
      return showTree(repo, addTree(repo, tree, now()));
    },
    commits(repo, { message, tree, parents, author, committer }) {
      if (!repo.trees[tree]) invalid('Tree SHA does not exist');
      for (const p of parents ?? []) if (!repo.commits[p]) invalid('Parent SHA does not exist or is not a commit object');
      const date = new Date(Math.floor(now() / SECOND) * SECOND).toISOString().replace('.000', ''), who = { date, ...(author ?? ME) };
      return showCommit(repo, addCommit(repo, { message, tree, parents, author: who, committer: committer ? { date, ...committer } : who }, now()));
    },
    refs(repo, { ref, sha }) {
      checkRef(ref);
      if (Object.hasOwn(repo.refs, ref)) invalid('Reference already exists');
      // Git can't hold both a and a/b.
      if (Object.keys(repo.refs).some(r => r.startsWith(`${ref}/`) || ref.startsWith(`${r}/`))) invalid('Reference update failed');
      if (!repo.commits[sha]) invalid('Object does not exist');
      repo.refs[ref] = sha;
      return showRef(repo, ref);
    },
  };

  function git(repo, request, what, rest) {
    const { method, query } = request;
    if (!Object.keys(repo.refs).some(r => r.startsWith('refs/heads/'))) no(409, 'Git Repository is empty.');
    if (method === 'POST' && !rest && Object.hasOwn(POST, what)) {
      allow(query);
      const body = bodyOf(request, BODIES[what]);
      tidy();
      return reply(201, POST[what](repo, body));
    }
    if (method === 'DELETE' && what === 'refs' && rest) {
      allow(query);
      const ref = `refs/${rest}`;
      if (!Object.hasOwn(repo.refs, ref)) invalid('Reference does not exist'); // ASSUMED. Only 204, 409 and 422 are documented
      if (ref === `refs/heads/${repo.default_branch}`) invalid('Cannot delete the default branch');
      repo.commits[repo.refs[ref]].at = now(); // kept for a while from now on
      repo.trees[repo.commits[repo.refs[ref]].tree].at = now();
      delete repo.refs[ref];
      tidy();
      return reply(204);
    }
    if (method !== 'GET' || !rest) notFound();
    if (what === 'matching-refs') {
      allow(query, 'page');
      const all = Object.keys(repo.refs).filter(r => r.startsWith(`refs/${rest}`)).sort(), page = Number(query.get('page') ?? 1);
      if (!Number.isInteger(page) || page < 1) invalid('Invalid page');
      // The next address has another form than the one that was asked for, as in GitHub's examples.
      const link = (n, rel) => `<${API}/repositories/${repo.id}/git/matching-refs/${rest}?page=${n}>; rel="${rel}"`, last = Math.ceil(all.length / PAGE);
      const links = [...(page > 1 ? [link(page - 1, 'prev'), link(1, 'first')] : []), ...(page < last ? [link(page + 1, 'next'), link(last, 'last')] : [])];
      return reply(200, all.slice((page - 1) * PAGE, page * PAGE).map(r => showRef(repo, r)), links.length ? { Link: links.join(', ') } : {});
    }
    if (what === 'ref') { allow(query); return Object.hasOwn(repo.refs, `refs/${rest}`) ? reply(200, showRef(repo, `refs/${rest}`)) : notFound(); }
    if (what === 'commits') { allow(query); return repo.commits[rest] ? reply(200, showCommit(repo, rest)) : notFound(); }
    if (what === 'trees') {
      allow(query, 'recursive');
      // ASSUMED: a commit's own hash won't do, since the page names only trees, branches and tags.
      const named = repo.refs[`refs/heads/${rest}`] ?? repo.refs[`refs/tags/${rest}`], sha = named ? repo.commits[named].tree : rest;
      return repo.trees[sha] ? reply(200, showTree(repo, sha)) : notFound();
    }
    return notFound();
  }

  return createSim({
    name: 'GitHub', serves: [`${API}/`], state, clock, onState: next => { state = next; },
    async route(request, sim) {
      for (const name of request.headers.keys()) if (!MAY_SEND.includes(name)) throw new TypeError(`Failed to fetch: the header ${name} is not allowed`);
      try {
        if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) no(401, 'Bad credentials');
        meter(request.method);
        const [, byName, id, what, rest] = /^\/(?:repos\/([^/]+\/[^/]+)|repositories\/(\d+))(?:\/git\/([a-z-]+)(?:\/(.+))?)?$/.exec(decodeURIComponent(request.path)) ?? notFound();
        const repo = state.repos.find(r => id ? r.id === Number(id) : `${r.owner}/${r.name}`.toLowerCase() === byName.toLowerCase());
        const allowed = repo && state.allowed.includes(repo.id);
        if (!repo || (repo.private && !allowed)) notFound(); // GitHub won't say that a private repository exists
        if (!allowed && request.method !== 'GET') no(403, 'Resource not accessible by personal access token');
        if (sim.readOnly && request.method !== 'GET') no(403, 'Resource not accessible by personal access token');
        if (repo.archived && request.method !== 'GET') no(403, 'Repository was archived so is read-only.');
        if (what) return git(repo, request, what, rest);
        if (request.method !== 'GET') notFound();
        allow(request.query);
        return reply(200, showRepo(repo));
      } catch (e) { if (e instanceof Response) return e; throw e; }
    },
    refuse: status => status === 401 ? refusal(401, 'Bad credentials') : [403, 429].includes(status) ? secondary(refused++ % 2 ? 429 : 403, retryAfter ? { 'retry-after': '60' } : undefined) : refusal(status, 'Server Error'),
    // Every branch the token can change, with its files as `ls -l` shows them.
    view: s => s.repos.filter(r => s.allowed.includes(r.id)).flatMap(r => Object.keys(r.refs).filter(ref => ref.startsWith('refs/heads/')).map(ref => ({
      id: ref, name: ref.slice('refs/heads/'.length), kind: 'branch', items: openTree(r.trees[r.commits[r.refs[ref]].tree].files).map(f => `${f.mode === '100755' ? '-rwxr-xr-x' : '-rw-r--r--'} ${f.path}`),
    }))),
    // What a person does on a branch is a new commit on top: two files swap names, one is deleted, or one gets a chmod.
    tamper(s, kind, id) {
      const repo = s.repos.find(r => s.allowed.includes(r.id) && r.refs[id]), head = repo?.refs[id];
      if (!head) return false;
      const files = openTree(repo.trees[repo.commits[head].tree].files), middle = files.length >> 1;
      const from = files.findIndex((f, i) => i >= middle && files[i + 1] && f.mode !== files[i + 1].mode);
      if (kind === 'move') { if (from < 0) return false; [files[from].mode, files[from + 1].mode] = [files[from + 1].mode, files[from].mode]; }
      else if (kind === 'remove') { if (files.length < 2) return false; files.splice(middle, 1); }
      else if (kind === 'edit') files[middle].mode = files[middle].mode === '100755' ? '100644' : '100755';
      else return false;
      pushTo(repo, id, files, now());
      return true;
    },
  });
}

// Puts new files on a branch, as a push or an edit on the website does. Tests use it to play the user.
export function pushTo(repo, ref, files, now) {
  const parent = repo.refs[ref], tree = addTree(repo, files.map(({ path, mode, content, sha }) => ({ path, mode, type: 'blob', sha: content === undefined ? sha ?? EMPTY : addBlob(repo, content, now) })), now);
  repo.refs[ref] = addCommit(repo, { message: 'Update files', tree, parents: parent ? [parent] : [], author: { ...ME, date: new Date(now).toISOString() } }, now);
}
export const filesOf = (repo, ref) => openTree(repo.trees[repo.commits[repo.refs[ref]].tree].files);
