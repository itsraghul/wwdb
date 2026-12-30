// Stores records as shuffled decks on one private Trello board. A record is a list, and the order
// of its cards is the data. The save protocol is in src/connector.js.
// Written from https://developer.atlassian.com/cloud/trello/ as of 2026-12-29.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, cardName } from '../../../src/codecs/deck.js';

const API = 'https://api.trello.com/1';
export const BOARD = "World's Worst Database";
const DECK = 52, DECK_BYTES = 28;
const PAGE = 1000; // the most Trello returns at once
const GAP = 125; // milliseconds between requests: 80 in 10 seconds, where Trello allows 100
const SETTLE = 3000; // time for another window's new board to show up

export const LIMITS = {
  // 193 bytes, 29 of encryption and 2 of length make 8 decks: 416 cards, one request each, about a minute.
  recordBytes: 193,
  // Trello allows about 5,000 open cards on a board, or 96 decks. This leaves room for a save in progress.
  totalBytes: 2048,
  // Every save uses up one of the lists a board may ever have, archived ones included.
  dailyBytes: 2048,
};
// Used only if Trello doesn't report a board's own limits.
const ROOM = { lists: { openPerBoard: 475, totalPerBoard: 2850 }, cards: { openPerBoard: 5000, totalPerBoard: 2_000_000 } };

const CARDS = new Map(Array.from({ length: DECK }, (_, i) => [cardName(i), i]));
// The names src/connector.js gives its containers.
const OURS = /^WWDB (writing [0-9a-f]{8} [0-9a-z]{1,10}|cover [0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
const ours = list => OURS.test(list.name);
const byId = (a, b) => (a.id < b.id ? -1 : 1); // Trello ids start with the creation time
const query = values => new URLSearchParams(values).toString();

export class TrelloBackend extends PieceConnector {
  #board = null; #me = null; #last = -Infinity;
  url = 'https://trello.com';
  // Getters, because the parent's constructor already needs them.
  get platform() { return 'trello'; }
  get title() { return 'Trello'; }
  get limits() { return LIMITS; }

  // In a header, so the token stays out of addresses and logs.
  authorise({ key, token }) { return { Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` }; }

  async call(path, options) {
    const early = Math.min(GAP, this.#last + GAP - this.now()); // the computer's clock may have been set back
    if (early > 0) await this.wait(early);
    this.#last = this.now();
    try { return await super.call(API + path, options); }
    catch (e) { throw e.code === 'missing' && (options?.method ?? 'GET') !== 'GET' ? erased() : e; }
  }

  // ---------- the board ----------
  async open() {
    this.#board = null; this.#me = null;
    let [board] = await this.#boards();
    if (!board) {
      const made = await this.call(`/boards/?${query({ name: BOARD, defaultLists: false, defaultLabels: false, prefs_permissionLevel: 'private' })}`, { method: 'POST' });
      // Another window may have done the same. Both must pick the same board, and the spare one goes.
      await this.wait(SETTLE);
      const seen = await this.#boards();
      board = seen[0] ?? made;
      if (board.id !== made.id && seen.some(b => b.id === made.id && !b.lists.length)) await this.#discard(made.id);
    }
    this.#board = board.id;
    if (/^https:\/\/trello\.com\//.test(board.url)) this.url = board.url;
  }

  // Boards that are safe to use, best first. A board that only shares the name is skipped, and so is
  // one that somebody else made and shared with this user.
  async #boards() {
    const all = whole(await this.call(`/members/me/boards?${query({ filter: 'all', fields: 'name,desc,closed,url,idMemberCreator', lists: 'all' })}`), 'boards');
    // `used` boards have had a cover or a record, so they may hold the user's data.
    const same = all.filter(b => b.name === BOARD);
    if (same.length) this.#me ??= (await this.call(`/members/me?${query({ fields: 'id' })}`)).id;
    if (same.some(b => !b.idMemberCreator) || (same.length && !this.#me)) throw new WwdbError('trello', 'Trello did not say who made the WWDB board, so WWDB stopped.');
    const named = same.filter(b => b.idMemberCreator === this.#me).map(b => ({ ...b, used: b.lists.some(l => ours(l) && !l.name.startsWith('WWDB writing')) }));
    // Each may hold records the other doesn't, so only the user can choose.
    const rivals = named.filter(b => b.used && !b.closed).sort(byId);
    if (rivals.length > 1) throw new WwdbError('conflict', `You have more than one WWDB board in Trello, perhaps because one was copied or reopened. Close the ones you don't want, then connect again. ${rivals.map(b => b.url).join(' ')}`);
    // An empty board is one whose setup was cut short. A description means somebody else is using it.
    const good = named.filter(b => !b.closed && b.lists.every(ours) && (b.lists.length || !b.desc))
      .sort((a, b) => b.used - a.used || !!b.lists.length - !!a.lists.length || byId(a, b));
    // Starting an empty database now would look as if every record had vanished.
    const lost = !good[0]?.used && named.find(b => b.used);
    if (lost) throw new WwdbError('conflict', lost.closed ? `Your WWDB board in Trello is closed. Reopen it to keep its records, or delete it to start again. ${lost.url}`
      : `Your WWDB board has a list that WWDB didn't make. Move that list to another board, then connect again. ${lost.url}`);
    return good;
  }
  // Trello's support site says only closed boards can be deleted.
  async #discard(id) {
    await this.call(`/boards/${id}?${query({ closed: true })}`, { method: 'PUT', as: 'nothing', missingIsFine: true });
    await this.call(`/boards/${id}`, { method: 'DELETE', as: 'nothing', missingIsFine: true });
  }
  async #lists(filter) { return whole(await this.call(`/boards/${this.#board}/lists?${query({ filter, fields: 'name' })}`), 'lists'); }

  // Trello has the last word on how much a board may hold. It gives a count only past the warning
  // level. Below that, the warning level is the most there can be, which often settles it.
  async check(bytes) {
    const need = Math.ceil((bytes + 2) / DECK_BYTES) * DECK;
    const room = async () => {
      const { limits, closed } = await this.call(`/boards/${this.#board}?${query({ fields: 'limits,closed' })}`).catch(e => { throw e.code === 'missing' ? erased() : e; });
      if (closed) throw new WwdbError('conflict', `Your WWDB board in Trello is closed. Reopen it, then try again. ${this.url}`);
      const fits = async (kind, name, more, count) => {
        const { disableAt = ROOM[kind][name], warnAt, count: told, status } = limits?.[kind]?.[name] ?? {};
        const most = told ?? (status === 'ok' && disableAt - warnAt >= more ? warnAt : await count());
        return disableAt - most >= more;
      };
      return {
        lists: await fits('lists', 'openPerBoard', 1, async () => (await this.#lists('open')).length),
        total: await fits('cards', 'totalPerBoard', need, async () => (await this.#cards(`/boards/${this.#board}`, 'all')).length),
        open: await fits('cards', 'openPerBoard', need, async () => (await this.#cards(`/boards/${this.#board}`, 'open')).length),
        // Counted here, because past 1,000 lists Trello might not show them all, and then nobody
        // could tell whether the board is safe to delete.
        ever: (await this.#lists('all')).length + 1 < Math.min(PAGE, limits?.lists?.totalPerBoard?.disableAt ?? ROOM.lists.totalPerBoard),
      };
    };
    let fits = await room();
    // Trello may show only 1,000 of the cards at a time, and a board can hold five times that.
    for (let i = 0; i < 5 && fits.ever && fits.total && !fits.open && await this.#tidy(); i++) fits = await room();
    if (!fits.ever || !fits.total) throw new WwdbError('limit', 'The Trello board is full, because it keeps every deleted record in its archive. Copy out what you need, then erase the database. That frees all of it.');
    if (!fits.lists || !fits.open) throw new WwdbError('limit', 'The Trello board has no room for this. Delete a record first.');
  }
  // Puts away cards that a cut-off remove() left open in an archived list.
  async #tidy() {
    const lists = await this.call(`/boards/${this.#board}/lists?${query({ filter: 'closed', fields: 'name', cards: 'open', card_fields: 'id' })}`);
    const left = lists.filter(l => ours(l) && l.cards?.length);
    for (const l of left) await this.#archiveCards(l);
    return left.length > 0;
  }
  #archiveCards(list) { return this.call(`/lists/${list.id}/archiveAllCards`, { method: 'POST', as: 'nothing', missingIsFine: true }); }

  // Every card on a board or list, a page at a time. Trello pages by creation time in whole seconds,
  // and several cards share a second, so each page repeats the last second of the one before.
  async #cards(where, filter) {
    const found = new Map();
    for (let before = null; ;) {
      const page = await this.call(`${where}/cards?${query({ filter, fields: 'name,pos', limit: PAGE, sort: '-id', ...before && { before } })}`);
      const known = found.size;
      for (const c of page) found.set(c.id, c);
      if (page.length < PAGE) return [...found.values()];
      if (found.size === known) throw new WwdbError('trello', 'Trello did not return every card.');
      const oldest = Math.min(...page.map(c => parseInt(c.id.slice(0, 8), 16)));
      before = new Date((oldest + 1) * 1000).toISOString();
    }
  }

  // ---------- containers ----------
  // None once the board is gone, which the parent reports as erased in another window.
  async containers() {
    if (!this.#board) return [];
    const lists = await this.#lists('open').catch(e => { if (e.code === 'missing') return []; throw e; });
    return lists.map(({ id, name }) => ({ id, name }));
  }
  async create(name) {
    const { id } = await this.call(`/lists?${query({ name, idBoard: this.#board, pos: 'bottom' })}`, { method: 'POST' });
    return { id, name };
  }
  async fill(list, bytes, done) {
    const cards = encode(bytes).flat();
    for (const [i, card] of cards.entries()) {
      // A body keeps the address the same, so browsers don't have to ask permission for every card.
      await this.call('/cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idList: list.id, name: cardName(card), pos: (i + 1) * 16384 }) });
      done(i + 1, cards.length);
    }
  }
  async read(list) {
    const cards = await this.#cards(`/lists/${list.id}`, 'visible').catch(async e => {
      throw e.code === 'missing' && !(await this.containers()).length ? erased() : e;
    });
    cards.sort((a, b) => a.pos - b.pos);
    if (!cards.length && (await this.call(`/lists/${list.id}?${query({ fields: 'closed' })}`)).closed) throw new WwdbError('missing', 'Trello no longer has this. The list was archived.');
    const order = cards.map(({ name, pos }, i) => {
      if (!CARDS.has(name)) throw new Error('A card was renamed or added');
      if (!Number.isFinite(pos) || pos === cards[i - 1]?.pos) throw new Error('Two cards share a place');
      return CARDS.get(name);
    });
    return decode(Array.from({ length: Math.ceil(order.length / DECK) }, (_, i) => order.slice(i * DECK, (i + 1) * DECK)));
  }
  rename(list, name) { return this.call(`/lists/${list.id}?${query({ name })}`, { method: 'PUT' }); }
  // Trello can't delete a list, only archive it. That one request removes the record. Its cards would
  // still count as open, so they are archived too, but if that fails check() does it later.
  async remove(list) {
    await this.call(`/lists/${list.id}?${query({ closed: true })}`, { method: 'PUT', as: 'nothing', missingIsFine: true });
    await this.#archiveCards(list).catch(() => {});
  }
  drawn(bytes) { return { decks: encode(bytes) }; }

  // Deletes the board with its archive, unless something on it isn't WWDB's. If this stops after the
  // board is closed, erasing again finishes it, and a fresh connect() says the board is closed.
  async wipe() {
    const other = (await this.#lists('all')).find(l => !ours(l)) ?? (await this.#cards(`/boards/${this.#board}`, 'all')).find(c => !CARDS.has(c.name));
    if (other) throw new WwdbError('conflict', `Nothing was deleted, because the board holds something WWDB didn't make: "${other.name}". Move or delete it in Trello, then erase again.`);
    await this.#discard(this.#board);
    this.#board = null;
  }

  // Trello also uses 401 for things this login isn't allowed to do. Only "invalid token" means it ended.
  refusal(status, body) {
    if (status === 401) return /\b(invalid|expired) (app )?token\b/i.test(this.detail(body)) ? 'auth' : null;
    return super.refusal(status, body);
  }
  // Plain text for most errors, { error: 'CODE', message } for rate limits.
  detail(body) { return typeof body === 'string' ? body.slice(0, 200) : String(body?.message ?? body?.error ?? ''); }
}

const erased = () => new WwdbError('conflict', 'This database was erased in another window. Connect again.');

// Trello may cut a long answer short at 1,000 without saying so.
function whole(items, what) {
  if (items.length >= PAGE) throw new WwdbError('trello', `Trello may have left some ${what} out, so WWDB stopped.`);
  return items;
}
