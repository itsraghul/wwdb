// The GitHub connector: one branch per record in a private repository, holding a folder of empty files.
// Which files are marked as runnable is the data. The protocol is in src/connector.js.
//
// A branch name can't hold spaces, and renaming one goes on in the background at GitHub. So a save puts
// its commit on a branch with a temporary name, and the moment it counts is one request that makes a second
// branch, with the final name, on the same commit. The first one is then deleted:
//
//   wwdb-<box>-writing_<random id>_<time>               not finished
//   wwdb-<box>-<hash>-<save>-<random id>-<size>         saved, whether or not the first is still there
//
// <box> is random and ties the two together. WWDB never updates a branch, and never touches one whose
// whole name isn't of this form. Facts and links are in docs/apis/github.md.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, isOurs, RUN, PLAIN } from '../../../src/codecs/modes.js';

const SITE = 'https://github.com', API = 'https://api.github.com';
const REPO = /^[A-Za-z0-9][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const PREFIX = 'refs/heads/wwdb-';
const OURS = /^refs\/heads\/wwdb-([0-9a-f]{16})-(writing_[0-9a-f]{8}_[0-9a-z]{1,10}|cover_[0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
const SHA = /^[0-9a-f]{40}$/;
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'; // Git's hash of an empty file, the same everywhere
const MESSAGE = 'Update file permissions'; // the same for every save
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const PAUSE = SECOND; // GitHub asks for this much between writes
const LONGEST_WAIT = 5 * MINUTE; // a longer one is reported instead of waited out
const LOOKS = 8; // tries at reading a list that holds still

// recordBytes: a full record is 1,864 files. GitHub recommends at most 3,000 in a folder.
// savesPerDay: a save is six writes, and GitHub allows about 500 an hour that create something. Its rules forbid
// excessive automated activity, so WWDB stays at what a busy person might do.
// totalBytes: at most about 180 branches, where GitHub recommends no more than 5,000.
export const LIMITS = { recordBytes: 200, dailyBytes: 4096, totalBytes: 8 * 1024, savesPerDay: 60 };

const toRef = (box, name) => `${PREFIX}${box}-${name.slice('WWDB '.length).replaceAll(' ', '_')}`;
const fromRef = ref => { const m = OURS.exec(ref); return m && { box: m[1], name: `WWDB ${m[2].replaceAll('_', ' ')}` }; };
const isWriting = r => r.name.startsWith('WWDB writing ');
const isPlain = f => f?.type === 'blob' && f.sha === EMPTY && [RUN, PLAIN].includes(f.mode);

export class GitHubBackend extends PieceConnector {
  #repo; #link = null; #wrote = -Infinity; #until = -Infinity; #listed = []; #clean = new Set();

  constructor(options) {
    const { repo } = options ?? {}, send = options?.fetch ?? globalThis.fetch.bind(globalThis);
    if (typeof repo !== 'string' || !REPO.test(repo) || /\.git$/i.test(repo)) throw new WwdbError('input', 'Enter the repository as owner/name.');
    super({ ...options, fetch: (url, request) => this.#send(send, url, request) });
    this.#repo = repo;
  }
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'github'; }
  get title() { return 'GitHub'; }
  get limits() { return LIMITS; }
  get url() { return `${SITE}/${this.#repo}/branches`; }
  link(c) { return `${SITE}/${this.#repo}/tree/${toRef(c.id, c.name).slice('refs/heads/'.length)}`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }
  open() { return this.#private(); }

  // Looks again before every save, because somebody may have published the repository since.
  async check() {
    if (this.#today().saves + 1 > LIMITS.savesPerDay) throw new WwdbError('limit', `WWDB stops at ${LIMITS.savesPerDay} saves a day to go easy on ${this.title}. Try again after midnight UTC.`);
    if ((await this.#private()).archived) throw new WwdbError(this.platform, `${this.#repo} is archived, so nothing can be saved in it.`);
  }

  // ---------- containers ----------
  // One for each box: under its final name if it has one. A box with two final names is listed twice, and only
  // the right one opens.
  async containers() {
    const refs = await this.#refs();
    return refs.filter(r => !isWriting(r) || !refs.some(x => x.box === r.box && !isWriting(x))).map(({ box, name, sha }) => ({ id: box, name, sha }));
  }

  // Nothing is sent yet. A branch needs a commit first, so fill() makes it.
  async create(name) {
    const { day, saves } = this.#today();
    this.usage.set({ ...this.usage.get(), made: { day, saves: saves + 1 } });
    return { id: [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join(''), name, refs: [] };
  }

  async fill(c, bytes, done) {
    const files = encode(bytes);
    if ((await this.#make('blobs', { content: '', encoding: 'utf-8' })).sha !== EMPTY) throw odd();
    const tree = await this.#make('trees', { tree: files.map(({ path, mode }) => ({ path, mode, type: 'blob', sha: EMPTY })) });
    const commit = await this.#make('commits', { message: MESSAGE, tree: tree.sha, parents: [] }); // no parents, so it has nothing to do with the user's own branches
    c.sha = commit.sha;
    this.#clean.add(c.sha);
    await this.#branch(c, c.name);
    done(files.length, files.length);
  }

  async read(c) {
    const { files, whole } = await this.#files(c.sha);
    if (!whole || !files.every(isPlain)) throw new Error('This branch holds something WWDB did not make');
    return decode(files);
  }

  async rename(c, name) {
    // The commit outlives its branch, so a new one could be made even after another window erased everything.
    if (!this.#listed.some(r => r.box === c.id) && !await this.#has(toRef(c.id, c.name))) throw new WwdbError('missing', 'Another window removed this save before it was finished.');
    await this.#branch(c, name);
    c.name = name;
    // The save counts now, so trouble from here on must not look like a failed one. This save's temporary name
    // goes first, then those that an earlier save could not delete.
    const done = new Set(this.#listed.filter(r => !isWriting(r)).map(r => r.box)), left = this.#listed.filter(isWriting);
    try { for (const r of [...left.filter(r => r.box === c.id), ...left.filter(r => done.has(r.box))]) { await this.#onlyOurs(r); await this.#delete(r.ref); } } catch { /* remove() deletes them too */ }
  }

  // The final name goes first, in one request, so the record is gone even if the rest fails. A later save sweeps
  // up what is left.
  async remove(c) {
    const listed = (await this.#refs()).filter(r => r.box === c.id);
    for (const r of listed) await this.#onlyOurs(r);
    // Branches this window made count even if the list doesn't show them yet.
    const refs = [...new Set([...listed.map(r => r.ref), ...c.refs ?? []])].sort((a, b) => isWriting(fromRef(a)) - isWriting(fromRef(b)));
    for (const ref of refs) await this.#delete(ref);
  }
  // Looks at every branch before deleting the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const r of await this.#refs()) if (containers.some(c => c.id === r.box)) await this.#onlyOurs(r);
    await super.wipe(containers);
  }
  // GitHub keeps deleted commits for a while, encrypted. Only deleting the repository removes them, and a token
  // that could do that would be far too powerful.
  async erase() { return [...await super.erase(), `${SITE}/${this.#repo}/settings`]; }
  drawn(bytes) { return { files: encode(bytes) }; }

  // ---------- what GitHub's refusals mean ----------
  refusal(status, body) {
    const detail = this.detail(body);
    if (status === 429) { // every rate limit, see #send
      const left = this.#until - this.now();
      if (left > LONGEST_WAIT) throw new WwdbError('limit', `GitHub accepts no more requests from you for now. Try again in ${Math.ceil(left / MINUTE)} minutes.`);
    }
    if (status === 403 && /not accessible by personal access token/i.test(detail)) throw new WwdbError('auth', 'This token may not change the repository. Make one with "Contents: read and write" for it, then connect again.');
    if (status === 409) throw new WwdbError(this.platform, `The repository is empty or not ready. Add a README to it on GitHub, then connect again. ${detail}`.trim());
    return super.refusal(status, body);
  }
  detail(body) {
    if (typeof body === 'string') return body.slice(0, 200);
    return [body?.message, ...(Array.isArray(body?.errors) ? body.errors.map(e => e?.message) : [])].filter(x => typeof x === 'string').join(' ').slice(0, 300);
  }

  // ---------- internals ----------
  // The base class sees only a reply's body and Retry-After. This keeps the address of the next page, leaves a
  // pause between writes, and turns every way GitHub says "too fast" into a 429 with the time to wait.
  async #send(send, url, request) {
    this.#link = null;
    const tooFast = () => new Response(JSON.stringify({ message: 'Rate limit' }), { status: 429, headers: { 'Retry-After': String(Math.ceil((this.#until - this.now()) / SECOND)) } });
    // Asking again while limited can get an account banned, so nothing is sent until the time is up. A clock that was set back must not make that hours.
    if (this.#until - this.now() > HOUR) this.#until = this.now() + HOUR;
    if (this.now() < this.#until) return tooFast();
    const writing = request.method !== 'GET', early = Math.min(PAUSE, this.#wrote + PAUSE - this.now());
    if (writing && early > 0) await this.wait(early);
    try {
      const r = await send(url, request);
      this.#link = r.headers.get('Link');
      if (r.status !== 403 && r.status !== 429) return r;
      const body = await r.text(), after = Number(r.headers.get('Retry-After')), spent = r.headers.get('x-ratelimit-remaining') === '0';
      if (r.status === 403 && !after && !spent && !/rate limit/i.test(body)) return new Response(body, { status: 403 });
      const wait = after ? after * SECOND : spent ? Number(r.headers.get('x-ratelimit-reset')) * SECOND - this.now() : MINUTE;
      this.#until = this.now() + Math.min(HOUR, Math.max(after ? SECOND : MINUTE, wait || 0));
      return tooFast();
    } finally { if (writing) this.#wrote = this.now(); }
  }
  #at(path) { return `${API}/repos/${this.#repo}${path}`; }

  // Refuses a repository that is public, or that isn't the one the user named.
  async #private() {
    const r = await this.call(this.#at(''), { missingIsFine: true });
    if (!r) throw this.#gone();
    if (r.private !== true) throw new WwdbError(this.platform, `${this.#repo} is public, so WWDB will not use it. Make it private, or make a new private repository only for WWDB.`);
    // A browser would turn a redirected write into a read.
    if (String(r.full_name).toLowerCase() !== this.#repo.toLowerCase()) throw new WwdbError(this.platform, `${this.#repo} is now called ${r.full_name}. Connect again with that name.`);
    // Whoever can read the original can also read the commits of its forks.
    if (r.fork) throw new WwdbError(this.platform, `${this.#repo} is a fork. Make a new private repository only for WWDB.`);
    return r;
  }
  // Not "missing", because then deleting everything would seem to have worked. GitHub says the same about a
  // repository that is gone and one the token can't see.
  #gone() { return new WwdbError(this.platform, `GitHub does not show ${this.#repo} to this token. Check the name, and that the token covers this repository.`); }

  // WWDB's branches: [{ ref, box, name, sha }].
  async #refs() {
    let { found, pages } = await this.#pages();
    // A branch deleted between two pages moves the rest up and one gets skipped, so a saved record would look
    // deleted. The deleted one was on a page already read. So a list of several pages counts only if a second
    // look still has everything in it. New branches hide nothing.
    for (let looks = 1; pages > 1; looks++) {
      if (looks === LOOKS) throw new WwdbError(this.platform, 'Your list of branches kept changing, so nothing was touched. Try again.');
      if (looks > 1) await this.wait(SECOND * (looks - 1));
      const again = await this.#pages(), kept = [...found].every(([ref, sha]) => again.found.get(ref) === sha);
      ({ found, pages } = again);
      if (kept) break;
    }
    return this.#listed = [...found].flatMap(([ref, sha]) => { const ours = fromRef(ref); return ours ? [{ ref, ...ours, sha }] : []; });
  }
  // Every branch that starts like WWDB's, the user's own included: { found: Map(ref -> sha), pages }. A new
  // branch can push one onto the next page, which then shows up twice.
  async #pages() {
    const found = new Map();
    for (let url = this.#at(`/git/matching-refs/${PREFIX.slice('refs/'.length)}`), pages = 1; ; pages++) {
      const page = await this.call(url, { missingIsFine: true });
      if (!page) throw this.#gone();
      if (!Array.isArray(page) || !page.every(r => typeof r?.ref === 'string' && SHA.test(r.object?.sha))) throw odd();
      for (const { ref, object } of page) found.set(ref, object.sha);
      url = /<([^<>]+)>\s*;\s*rel="next"/.exec(this.#link ?? '')?.[1];
      if (!url) return { found, pages };
      if (!url.startsWith(`${API}/`)) throw odd(); // the token goes with it
    }
  }
  async #has(ref) { return Boolean(await this.call(this.#at(`/git/ref/${ref.slice('refs/'.length)}`), { missingIsFine: true })); }

  async #make(what, body) {
    const made = await this.call(this.#at(`/git/${what}`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), missingIsFine: true });
    if (!made) throw this.#gone();
    if (what !== 'refs' && !SHA.test(made.sha)) throw odd();
    return made;
  }
  async #branch(c, name) {
    const ref = toRef(c.id, name);
    c.refs.push(ref); // before asking, because a lost reply may hide that it worked
    const made = await this.#make('refs', { ref, sha: c.sha });
    if (made.ref !== ref || made.object?.sha !== c.sha) throw Object.assign(odd(), { unsure: true });
  }
  async #delete(ref) {
    try { await this.call(this.#at(`/git/${ref}`), { method: 'DELETE', as: 'nothing', missingIsFine: true }); }
    catch (e) {
      // GitHub doesn't say how it answers for a branch that is already gone, so look.
      if (['auth', 'limit'].includes(e.code) || await this.#has(ref)) throw e;
    }
  }

  // The files of a commit, sorted, because GitHub promises no order. A commit never changes.
  async #files(sha) {
    const commit = await this.call(this.#at(`/git/commits/${sha}`));
    if (!SHA.test(commit?.tree?.sha)) throw odd();
    const { tree, truncated } = await this.call(this.#at(`/git/trees/${commit.tree.sha}`)) ?? {};
    if (!Array.isArray(tree) || typeof truncated !== 'boolean') throw odd();
    return { files: [...tree].sort((a, b) => (a.path < b.path ? -1 : 1)), whole: !truncated };
  }
  // WWDB puts only empty files with its own names on a branch. Anything else is the user's.
  async #onlyOurs({ ref, sha }) {
    if (this.#clean.has(sha)) return;
    const { files, whole } = await this.#files(sha).catch(e => { if (e.code === 'missing') return { files: [], whole: true }; throw e; });
    const other = files.find(f => !isPlain(f) || !isOurs(f.path));
    if (other || !whole) throw new WwdbError(this.platform, `The branch "${ref.slice('refs/heads/'.length)}" also holds something WWDB did not make${other ? `, "${other.path}"` : ''}, so WWDB did not delete it. Copy it somewhere else, delete it from this branch and try again.`);
    this.#clean.add(sha);
  }

  // Kept under its own name and day, beside the base class's { day, bytes }.
  #today() {
    const day = new Date(this.now()).toISOString().slice(0, 10), made = this.usage.get()?.made;
    return made?.day === day ? made : { day, saves: 0 };
  }
}

const odd = () => new WwdbError('github', 'GitHub sent an answer WWDB does not understand, so it stopped.');
