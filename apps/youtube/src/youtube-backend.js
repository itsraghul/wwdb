// Stores each record as one private playlist. Which of 256 videos comes next holds the data.
// API reference: https://developers.google.com/youtube/v3/docs
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { inMemory } from '../../../src/usage.js';
import { encode, decode } from '../../../src/codecs/setlist.js';

const API = 'https://youtube.googleapis.com/youtube/v3/';
const PAGE = 50; // the most a list request returns
// https://developers.google.com/youtube/v3/determine_quota_cost. A failed request costs "at least"
// one unit, so it is counted in full here.
const READ = 1, WRITE = 50;
const RESERVE = 100; // left over after a save, so today's records can still be opened
const TRIES = 3; // times to read a list of playlists that changes between its pages

// Everything has to fit in YouTube's 10,000 units a day, including setting up and a first save:
//   set up   list 2 + create 50 + 21 videos 1,050 + read back 1 + list 2 + rename 50        = 1,155
//   save     list 1 + cover 1 + create 50 + 138 videos 6,900 + read 3 + list 2 + rename 50  = 7,007
// check() asks for more than that, up to 7,164: reading back twice, slow lists, an old copy to
// remove and the reserve. So the day needs 1,155 + 2 + 7,164 = 8,321, and the 1,679 left covers
// 33 videos that have gone from YouTube. 138 is the most videos a 100-byte record can take
// (129 bytes once encrypted). dailyBytes only has to stay out of the way: units run out first,
// but its day ends at midnight UTC, so it can hold parts of two YouTube days.
export const LIMITS = { recordBytes: 100, dailyBytes: 400, totalBytes: 2048, quota: 10_000 };

// The names src/connector.js gives its playlists. Anything else on the account is left alone.
const OURS = /^WWDB (writing [0-9a-f]{8} [0-9a-z]{1,10}|cover [0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
// The description says which video list a playlist was written with. It is not secret, and changing
// it can only make a record fail to open.
const note = version => `Made by WWDB with video list ${version}. Changing this playlist breaks it.`;
const versionIn = text => { const v = Number(/video list (\d{1,6})\./.exec(text)?.[1]); return text === note(v) ? v : null; };

const pacific = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const pagesFor = n => Math.floor(n / PAGE) + 1;
const mostVideos = bytes => encode(new Uint8Array(bytes).fill(255)).length;

export class YouTubeBackend extends PieceConnector {
  #alphabet; #rowOf; #units;
  #gone = new Set();  // videos YouTube said it doesn't have, so they are only paid for once
  #playlists = 0;     // how many the account has, ours or not, which decides what listing them costs
  #finish = 0;        // units the current save needs after its last video
  #videos = [];
  #wiped = new Set(); // deleted by erase(), though YouTube may go on listing them for a while
  #reason = null;

  // alphabet: { version, rows, title(id) }. rows is 256 lists of [main, spare, spare].
  constructor({ alphabet, practice = false, usage = inMemory(), now = () => Date.now(), fetch: f = globalThis.fetch.bind(globalThis), ...rest }) {
    checkAlphabet(alphabet, practice);
    super({ ...rest, usage, now, fetch: (url, options) => { this.#spend(options.method === 'GET' ? READ : WRITE); return f(url, options); } });
    this.#alphabet = alphabet;
    this.#rowOf = new Map(alphabet.rows.flatMap((ids, row) => ids.map(id => [id, row])));
  }
  get platform() { return 'youtube'; }
  get title() { return 'YouTube'; }
  get limits() { return LIMITS; }
  get url() { return 'https://www.youtube.com/feed/playlists'; }
  link(c) { return `https://www.youtube.com/playlist?list=${encodeURIComponent(c.id)}`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }
  drawn() { return { videos: this.#videos.map(id => ({ id, title: this.#alphabet.title(id) })) }; }

  // ---------- quota ----------
  // Units WWDB may still spend today, as far as this browser knows. Other browsers count separately.
  quotaLeft() {
    const u = this.usage.get();
    return u?.quotaDay === this.#today() ? Math.max(0, LIMITS.quota - u.units) : LIMITS.quota;
  }
  #today() { return pacific.format(this.now()); } // YouTube's day ends at midnight Pacific, summer time included
  #spend(units) { this.usage.set({ ...this.usage.get(), quotaDay: this.#today(), units: LIMITS.quota - this.quotaLeft() + units }); }
  #afford(units, what) {
    const left = this.quotaLeft();
    if (units > left) throw new WwdbError('limit', `${what} needs up to ${units} YouTube units and ${left} of today's ${LIMITS.quota} are left. They reset at midnight Pacific time.`);
  }
  // The most it can cost to look at the playlists this many times, with one more playlist than last time.
  #looks(times) { const pages = pagesFor(this.#playlists + 1); return times * pages * (pages > 1 ? TRIES : 1) * READ; }
  // Refuses a save that doesn't fit in today's units before anything is written.
  async check(bytes, containers) {
    const videos = mostVideos(bytes), copies = {};
    for (const { name } of containers) { const hash = /^WWDB ([0-9a-f]{24})-/.exec(name)?.[1]; if (hash) copies[hash] = (copies[hash] ?? 0) + 1; }
    const old = Math.max(1, ...Object.values(copies)); // this isn't told which record it is, so it plans for the worst
    // Two looks at the videos, the rename, up to eight looks at the playlists (one before the
    // rename, six for the new name to appear and one to spare), and removing the old copies.
    this.#finish = 2 * pagesFor(videos) * READ + WRITE + this.#looks(8) + old * WRITE + RESERVE;
    this.#afford(WRITE + videos * WRITE + this.#finish, 'This save');
  }

  // ---------- playlists ----------
  // A playlist deleted while the pages are read moves the next one into a page already read, so a
  // record could seem to be missing. A list of several pages is only believed if its count holds throughout.
  async containers() {
    for (let attempt = 1; ; attempt++) {
      const { items, steady } = await this.#all('playlists', { part: 'snippet,status', mine: true });
      this.#playlists = items.length;
      if (steady) return items.map(p => this.#container(p)).filter(c => OURS.test(c.name));
      if (attempt === TRIES) throw new WwdbError('youtube', 'YouTube’s list of playlists kept changing. Try again.');
      await this.wait(1000);
    }
  }
  #container(p) { return { id: p.id, name: p.snippet?.title, version: versionIn(p.snippet?.description), isPrivate: p.status?.privacyStatus === 'private' }; }

  async create(name) {
    const body = { snippet: { title: name, description: note(this.#alphabet.version) }, status: { privacyStatus: 'private' } };
    return this.#container(await this.#send('POST', 'playlists', 'snippet,status', body));
  }
  // YouTube clears a description that an update leaves out, so it is always sent again.
  async rename(c, name) {
    const description = note(this.#alphabet.version);
    const { snippet } = await this.#send('PUT', 'playlists', 'snippet', { id: c.id, snippet: { title: name, description } });
    if (snippet?.title !== name || snippet.description !== description) throw new WwdbError('youtube', 'YouTube did not keep the playlist’s name.');
  }
  remove(c) { return this.call(`${API}playlists?${new URLSearchParams({ id: c.id })}`, { method: 'DELETE', as: 'nothing', missingIsFine: true }); }
  async wipe(containers) {
    const left = containers.filter(c => !this.#wiped.has(c.id));
    if (left.length) this.#afford(left.length * WRITE + this.#looks(3), 'Deleting everything'); // erase() looks again up to three times
    for (const c of left) { await this.remove(c); this.#wiped.add(c.id); }
  }

  // ---------- videos ----------
  async fill(c, bytes, done) {
    if (!c.isPrivate) throw new WwdbError('youtube', 'YouTube did not make the playlist private, so nothing was written to it.');
    if (c.version !== this.#alphabet.version) throw new WwdbError('youtube', 'YouTube did not keep the playlist’s description.');
    const rows = encode(bytes);
    this.#videos = [];
    for (const [i, row] of rows.entries()) {
      this.#videos.push(await this.#add(c, row, i, (rows.length - i) * WRITE + this.#finish));
      done(i + 1, rows.length);
    }
  }
  // Adds the row's main video, or a spare if YouTube no longer has it. Returns the one it used.
  async #add(c, row, position, needed) {
    for (const id of this.#alphabet.rows[row]) {
      if (this.#gone.has(id)) continue;
      this.#afford(needed, 'The rest of this save'); // missing videos may have used up the slack
      let item;
      try { item = await this.#send('POST', 'playlistItems', 'snippet', { snippet: { playlistId: c.id, resourceId: { kind: 'youtube#video', videoId: id } } }); }
      catch (e) {
        if (e.reason === 'videoAlreadyInPlaylist') throw new WwdbError('youtube', 'YouTube says this video is already in the playlist, so the record can’t be written.');
        if (e.reason !== 'videoNotFound') throw e;
        this.#gone.add(id);
        continue;
      }
      if (item.snippet?.resourceId?.videoId !== id || item.snippet.position !== position) throw new WwdbError('youtube', 'YouTube put a video in the wrong place.');
      return id;
    }
    throw new WwdbError('youtube', 'A video this record needs has gone from YouTube, and so have both of its spares. WWDB needs a new video list.');
  }
  async read(c) {
    if (c.version === null) throw new Error('The description was changed');
    if (c.version !== this.#alphabet.version) throw new WwdbError('version', `This was saved with video list ${c.version}, and this copy of WWDB has list ${this.#alphabet.version}. Open it with a copy that has list ${c.version}.`);
    // YouTube's own count isn't used: the size in the name and the encryption already catch a missing video.
    const { items } = await this.#all('playlistItems', { part: 'snippet', playlistId: c.id });
    items.sort((a, b) => a.snippet.position - b.snippet.position);
    if (items.some((item, i) => item.snippet.position !== i)) throw new Error('A video is missing');
    return decode(items.map(item => this.#rowOf.get(item.snippet.resourceId?.videoId))); // throws on unknown or repeated rows
  }

  // ---------- requests ----------
  // Every page of a list. `steady` is false if the total changed between pages, or isn't what arrived.
  // One page can't have shifted, so its total is ignored: Google doesn't promise that it is exact.
  async #all(what, query) {
    const items = new Map(), totals = new Set(), seen = new Set();
    for (let page; ;) {
      const r = await this.call(`${API}${what}?${new URLSearchParams({ ...query, maxResults: PAGE, ...page && { pageToken: page } })}`);
      for (const item of r.items ?? []) items.set(item.id, item);
      totals.add(r.pageInfo?.totalResults);
      page = r.nextPageToken;
      if (!page) return { items: [...items.values()], steady: totals.size === 1 && totals.has(items.size) || !seen.size };
      if (seen.has(page)) throw new WwdbError('youtube', 'YouTube sent the same page twice.'); // or this would spend the whole quota
      seen.add(page);
    }
  }
  #send(method, what, part, body) {
    return this.call(`${API}${what}?${new URLSearchParams({ part })}`, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  }
  async call(url, options = {}) {
    if (options.method) this.#afford(WRITE, 'This change');
    this.#reason = null;
    try { return await super.call(url, options); } catch (e) { throw Object.assign(e, { reason: this.#reason }); }
  }
  refusal(status, body) {
    const reason = this.#reason = body?.error?.errors?.[0]?.reason ?? null;
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      this.#spend(this.quotaLeft()); // something else used the quota too
      return 'spent';
    }
    if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') return 'slow';
    if (reason === 'youtubeSignupRequired') return null; // a 401, but connecting again won't help
    return super.refusal(status, body);
  }
  detail(body) {
    if (this.#reason === 'youtubeSignupRequired') return 'This Google account has no YouTube channel. Create one on YouTube, then connect again.';
    if (this.#reason === 'insufficientPermissions') return 'Connect again and leave the YouTube box ticked.';
    return super.detail(body).replace(/<[^>]*>/g, ''); // YouTube puts links in some messages
  }
}

function checkAlphabet(alphabet, practice) {
  const { version, rows } = alphabet ?? {};
  if (!Number.isInteger(version) || rows?.length !== 256 || rows.some(r => r.length !== 3) || new Set(rows.flat()).size !== 768) throw new WwdbError('input', 'The video list needs a version and 256 rows of three different videos.');
  if (version === 0 && !practice) throw new WwdbError('input', 'These are made-up practice videos. They don’t exist on YouTube.');
}
