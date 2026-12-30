// The Online Go Server connector: one private collection in the user's SGF library per record, holding
// one game. Which point each stone is played on is the data. The protocol is in src/connector.js.
//
// OGS can't rename a collection. But a collection can hold another one, and creating that is a single
// request. So a record's final name is an empty private collection inside it, added last:
//
//   WWDB writing <random id> <time>/                                          not finished: no name inside
//   WWDB writing <random id> <time>/WWDB <hash>-<save>-<random id>-<size>/    saved, with the game beside it
//
// Taking the inner collection away again is one request too, so a delete either happens or doesn't.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode } from '../../../src/codecs/go.js';
import { toSgf, fromSgf } from './sgf.js';

const SITE = 'https://online-go.com', API = `${SITE}/api/v1/`;
const OUTER = /^WWDB writing /, LABEL = /^WWDB (cover |[0-9a-f]{24}-)/;
// A whole name on its own, outside the collection it belongs in. See #tidy.
const STRAY = /^WWDB (cover [0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
// OGS publishes no request limits. Its developer gave one SGF a second, and a user was refused at about
// two requests a second. So every request waits until this long after the one before.
const PAUSE = 1100;
const SLOW_LIST = [3000, 6000]; // pauses while the library doesn't show a change yet

// recordBytes: one game always costs one upload, so size is free. Encryption adds 29, and a full record is
// 189 moves, the length of an ordinary game. The format itself stops at 200 bytes.
// savesPerDay, totalBytes: OGS gives no numbers and is small and free, and every save leaves a junk game in its
// database, perhaps for good. So WWDB stays at what a keen player might upload by hand.
export const LIMITS = { recordBytes: 160, dailyBytes: 4096, totalBytes: 8 * 1024, savesPerDay: 30 };

export class OgsBackend extends PieceConnector {
  #me = null; #ended = -Infinity; #strays = [];

  constructor(options) {
    const send = options.fetch ?? globalThis.fetch.bind(globalThis);
    super({ ...options, fetch: async (url, request) => {
      const early = this.#ended + PAUSE - this.now();
      if (early > 0) await this.wait(early);
      try {
        const r = await send(url, request);
        // The base class reads only JSON, so a game's text is handed over as a JSON string.
        return r.ok && SGF.test(url) ? Response.json(await r.text()) : r;
      } finally { this.#ended = this.now(); }
    } });
  }
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'ogs'; }
  get title() { return 'Online-Go'; }
  get limits() { return LIMITS; }
  get url() { return this.#me ? `${SITE}/library/${this.#me}` : SITE; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }
  async open() {
    this.#me = null;
    const { id } = await this.call(`${API}me/`) ?? {};
    if (!Number.isInteger(id)) throw odd();
    this.#me = id;
  }

  // Carries the name inside each collection, or its own while there is none. A game with two names is
  // listed twice, and only the right one opens.
  async containers() {
    return (await this.#library()).flatMap(box => {
      const labels = box.inside.filter(c => LABEL.test(c.name));
      return (labels.length ? labels : [box]).map(({ name }) => ({ id: box.id, name, games: box.games }));
    });
  }

  async check() {
    if (this.#today().saves + 1 > LIMITS.savesPerDay) throw new WwdbError('limit', `Each save uploads a game, and WWDB stops at ${LIMITS.savesPerDay} a day to go easy on ${this.title}. Try again after midnight UTC.`);
  }

  // OGS doesn't document what creating answers, so the new collection is looked up by its name, which is random.
  async create(name) {
    const { day, saves } = this.#today();
    this.usage.set({ ...this.usage.get(), made: { day, saves: saves + 1 } }); // counted first, because a dropped request may still have worked
    await this.#createIn('0', name);
    for (let attempt = 0; ; attempt++) {
      const box = (await this.#library()).find(b => b.name === name);
      if (box?.private) return { id: box.id, name };
      if (box) {
        await this.remove(box).catch(() => {});
        throw new WwdbError(this.platform, `${this.title} did not make the collection private.`);
      }
      if (attempt === SLOW_LIST.length) throw new WwdbError(this.platform, `${this.title} does not show the new collection.`);
      await this.wait(SLOW_LIST[attempt]);
    }
  }

  // The whole game goes up in one request. OGS doesn't check it, so only reading it back proves anything.
  async fill(c, bytes, done) {
    const moves = encode(bytes), form = new FormData();
    form.append('file', new File([toSgf(moves)], 'game.sgf', { type: 'application/x-go-sgf' }));
    await this.call(`${API}me/games/sgf/${c.id}`, { method: 'POST', body: form, as: 'nothing' });
    done(moves.length, moves.length);
  }

  async read(c) {
    const { games } = c.games ? c : await this.#find(c) ?? {}; // a listed collection already knows its game
    if (!games) throw new WwdbError('missing', `${this.title} no longer has this.`);
    if (games.length !== 1) throw new Error('Not exactly one game');
    c.game = games[0].id;
    return decode(fromSgf(await this.call(`${API}games/${c.game}/sgf?without-comments=1`)));
  }

  rename(c, name) { return this.#createIn(String(c.id), name); }

  // The name goes first, in one request, so the record is gone even if the rest fails. A later save sweeps up
  // what is left. A collection is always emptied before it goes: OGS doesn't say where its games would end up.
  async remove(c) {
    const box = await this.#find(c);
    if (!box) return;
    const before = this.#strays; // not from this delete, so perhaps the user's
    this.#onlyOurs(box);
    for (const label of box.inside) await this.#change({ delete_collections: [String(label.id)] });
    for (const game of box.games) await this.#change({ delete_entries: [String(game.entry)] });
    await this.#change({ delete_collections: [String(box.id)] });
    // How OGS answers a delete isn't documented either, so look.
    for (const pause of [...SLOW_LIST, null]) {
      if (!await this.#find(c)) return this.#tidy(before);
      if (pause) await this.wait(pause);
    }
    throw new WwdbError(this.platform, `${this.title} still shows a collection that WWDB deleted.`);
  }
  // Looks at every collection before deleting the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const box of await this.#library()) if (containers.some(c => c.id === box.id)) this.#onlyOurs(box);
    await super.wipe(containers);
  }
  link(c) { return c.game ? `${SITE}/game/${c.game}` : `${this.url}/${c.id}`; }
  drawn(bytes) { return { moves: encode(bytes) }; }
  detail(body) { return typeof body?.detail === 'string' ? body.detail : typeof body?.error === 'string' ? body.error : ''; }

  // ---------- internals ----------
  // WWDB's collections at the top of the library: [{ id, name, private, inside, games: [{ entry, id }] }].
  // The lists are only known from the site's own code, so anything unexpected stops here.
  async #library() {
    const { collections, games } = await this.call(`${API}library/${this.#me}`) ?? {};
    const whole = Number.isInteger, place = p => p === null || p === undefined || whole(p);
    if (!Array.isArray(collections) || !collections.every(c => whole(c?.[0]) && typeof c[1] === 'string' && place(c[3]))) throw odd();
    if (!Array.isArray(games) || !games.every(g => whole(g?.[0]) && whole(g[1]) && place(g[2]))) throw odd();
    const all = collections.map(([id, name, hidden, parent]) => ({ id, name, private: hidden === true || hidden === 1, parent: parent || 0 }));
    const within = id => ({
      inside: all.filter(c => c.parent === id).map(c => ({ ...c, ...within(c.id) })),
      games: games.filter(g => g[2] === id).map(([entry, game]) => ({ entry, id: game })),
    });
    this.#strays = all.filter(c => !c.parent && c.private && STRAY.test(c.name) && !within(c.id).inside.length && !within(c.id).games.length);
    return all.filter(c => !c.parent && OUTER.test(c.name)).map(c => ({ ...c, ...within(c.id) }));
  }
  async #find(c) { return (await this.#library()).find(b => b.id === c.id); }

  // Another window can add the final name to a collection just as this one deletes it. OGS may then move the name
  // to the top of the library, where WWDB never puts one. If one turned up there during the delete, it goes too.
  async #tidy(before) {
    for (const c of this.#strays) if (!before.some(b => b.id === c.id)) await this.#change({ delete_collections: [String(c.id)] });
  }

  // WWDB puts one game and one empty, named collection in each of its own. Anything more is the user's.
  #onlyOurs(box) {
    const { inside, games } = box, extra = inside.length > 1 || games.length > 1 || inside.some(c => !LABEL.test(c.name) || c.inside.length || c.games.length);
    if (extra) throw new WwdbError(this.platform, `The collection "${box.name}" in your SGF library also holds something WWDB did not put there, so WWDB did not delete it. Take that out on ${this.title} and try again.`);
  }

  #createIn(parent, name) { return this.#send(`library/${this.#me}/collections`, { parent_id: parent, name, private: 1 }); }
  #change(what) { return this.#send(`library/${this.#me}`, what, { missingIsFine: true }); }
  #send(where, body, more) {
    return this.call(API + where, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), as: 'nothing', ...more });
  }

  // Kept under its own name and day, beside the base class's { day, bytes }.
  #today() {
    const day = new Date(this.now()).toISOString().slice(0, 10), made = this.usage.get()?.made;
    return made?.day === day ? made : { day, saves: 0 };
  }
}

const SGF = /\/games\/\d+\/sgf\?/;
const odd = () => new WwdbError('ogs', 'Online-Go sent a library WWDB does not understand, so nothing was touched.');
