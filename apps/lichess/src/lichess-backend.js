// The database: private Lichess studies, one or more chess games per record.
//
// Lichess has no all-or-nothing save, so a save adds the new games, reads them back,
// and only then deletes the old ones. Each chapter is named
//   <keyed hash of the record key>-<save number>-<random id>-<part>of<parts>
// and only the highest save number may ever be returned. If its games are incomplete,
// reading fails instead of quietly falling back to an older value.
import { encode, decode } from '../../../src/codecs/chess.js';
import { WwdbError } from '../../../src/errors.js';
import { openVault, SALT_BYTES } from '../../../src/vault.js';
import { checkKey, checkNewPassphrase, nextSave, pack } from '../../../src/record.js';
import { toPgn, joinPgn, parseStudy } from './study-pgn.js';

const SITE = 'https://lichess.org';
const STUDY = /^WWDB (\d+)$/;
const COVER = /^WWDB cover ([0-9a-f]{8}) (\d{1,2})of(\d{1,2}) \(do not delete\)$/;
const SETUP = /^WWDB setup ([0-9a-f]{8}) ([0-9a-z]{1,10})$/;
const PART = /^([0-9a-f]{24})-(\d{1,9})-([0-9a-f]{8})-(\d{1,2})of(\d{1,2})$/;
const CHAPTERS_PER_STUDY = 64; // Lichess's own limit
const BYTES_PER_MOVE = 0.55; // measured average, used only for the total size cap
const SETTLE = 3000; // pause before checking a save a second time
const MINUTE = 60_000; // Lichess asks for at least this long after a 429
const DAY = 24 * 60 * MINUTE;
const LONGEST_SETUP = 5 * MINUTE, SETUP_AGE = 2 * LONGEST_SETUP; // a set-up gives up long before others ignore it
export const LIMITS = { recordBytes: 4096, dailyBytes: 4096, totalBytes: 64 * 1024 };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const context = v => `lichess ${v.hash}-${v.save}-${v.id}`;
const memory = () => { let v = null; return { get: () => v, set: x => { v = x; } }; };

export class LichessBackend {
  #getToken; #fetch; #wait; #onWait; #usage; #now; #queue = Promise.resolve(); #vault = null; #cover = null; #user = null; #session = 0; #coverGames = '';

  // `usage` remembers how much was saved today: { get(), set({ day, bytes }) }.
  constructor({ getToken, fetch: f = globalThis.fetch.bind(globalThis), wait = sleep, onWait = () => {}, usage = memory(), now = Date.now }) {
    this.#getToken = getToken; this.#fetch = f; this.#wait = wait; this.#onWait = onWait; this.#usage = usage; this.#now = now;
  }
  get url() { return `${SITE}/study/mine/hot`; }

  // Finds the user's database, or creates it on first use. An error with `startOver` set means only startOver() can help.
  connect(passphrase) { return this.#serial(() => this.#connect(passphrase)); }

  // Deletes a database that can't be opened any more, with whatever is left in it, and sets up a new one.
  startOver(passphrase) {
    return this.#serial(async () => {
      if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
      checkNewPassphrase(passphrase); // before anything is deleted
      this.#user = (await this.#call('/api/account')).id;
      const studies = await this.#studies(), all = coversOf(studies), records = partsOf(studies);
      if (all.length > 1 ? records.length : all.length && bytesOf(all[0])) throw new WwdbError('conflict', 'This database can still be opened, so nothing was deleted. Connect instead.');
      // Another window may have finished its own set-up since.
      const known = new Set(studies.flatMap(s => s.chapters).map(c => c.chapterId)), now = await this.#studies();
      if ([...chaptersNamed(now, COVER), ...chaptersNamed(now, PART)].some(c => !known.has(c.chapterId))) throw new WwdbError('conflict', 'Another window finished setting up this database, so nothing was deleted. Connect instead.');
      await this.#remove([...records.sort((a, b) => a.save - b.save), ...chaptersNamed(studies, COVER), ...chaptersNamed(studies, SETUP)]);
      await this.#connect(passphrase);
    });
  }

  // Resolves to { games, url, warning? }. A warning means the save worked but old games are still there.
  // raid: only src/raid.js sets this. Without it, keys that belong to RAID records are refused.
  put(key, value, { raid = false } = {}) {
    return this.#serial(async () => {
      const vault = this.#ready(), plain = pack(key, value, LIMITS, 'Lichess', raid);
      const day = new Date(this.#now()).toISOString().slice(0, 10), usage = this.#usage.get();
      const today = usage?.day === day ? usage.bytes : 0;
      if (today + plain.length > LIMITS.dailyBytes) throw new WwdbError('limit', `The daily limit is ${LIMITS.dailyBytes} bytes, to go easy on Lichess. ${LIMITS.dailyBytes - today} left until midnight UTC.`);

      const hash = await this.#hash(key), before = await this.#ours(), old = partsOf(before, hash);
      // This window still has the key, but a new browser needs a cover it can read.
      if (String(coversOf(before)[0].games) !== this.#coverGames) throw new WwdbError('damaged', 'Nothing was saved. The cover game was changed or damaged, so a new browser could not open this database. Copy your records, then delete the cover game and start again.');
      const version = { hash, save: nextSave(this.#now(), old.map(p => p.save)), id: hex(crypto.getRandomValues(new Uint8Array(4))) };
      const sealed = await vault.seal(plain, context(version)), games = encode(sealed);
      const used = before.flatMap(s => s.chapters).filter(c => PART.test(c.name) && !c.name.startsWith(hash)).reduce((n, c) => n + c.moves.length * BYTES_PER_MOVE, 0);
      if (used + sealed.length > LIMITS.totalBytes) throw new WwdbError('limit', 'The database is full. Delete a record first.');

      // Marker games from a set-up that was cut off. They do no harm, so failing to remove one doesn't matter.
      const stale = chaptersNamed(before, SETUP).filter(c => this.#now() - parseInt(SETUP.exec(c.name)[2], 36) * 1000 > DAY);
      await this.#remove(stale).catch(e => { if (e.code === 'auth') throw e; });
      const study = before.find(s => room(s) >= games.length) ?? await this.#createStudy(before);
      const named = games.map((moves, i) => ({ name: `${hash}-${version.save}-${version.id}-${i + 1}of${games.length}`, moves }));
      this.#usage.set({ day, bytes: today + plain.length }); // counted first, because a dropped save may still have landed
      const added = await this.#import(study, named);

      const landed = parts => named.every(g => parts.some(p => p.name === g.name && same(p.moves, g.moves)));
      let after, covered;
      const look = async () => { const found = await this.#studies(); after = partsOf(found, hash); covered = this.#covered(found); };
      try {
        await look();
        if (!landed(after)) { await this.#wait(SETTLE); await look(); } // it may just be slow to appear
      }
      catch (e) { throw new WwdbError(e.code ?? 'network', `The save could not be checked. Refresh the list to see if it went through. ${e.message}`); }
      if (!covered) { // without its cover, a record could never be opened again
        await this.#remove(added);
        throw new WwdbError('conflict', 'Nothing was saved. This database was erased or set up again in another window. Connect again.');
      }
      if (after.some(p => p.id !== version.id && (p.save >= version.save || !old.some(o => o.id === p.id)))) {
        await this.#remove(added);
        throw new WwdbError('conflict', 'Nothing was saved. This record was changed in another window.');
      }
      if (!landed(after)) {
        await this.#remove(added);
        throw new WwdbError('lichess', 'Nothing was saved. Lichess did not return the same moves.');
      }
      const result = { games, url: `${SITE}/study/${study.id}/${added[0].chapterId}` };
      try { await this.#remove(after.filter(p => p.id !== version.id)); }
      catch (e) { result.warning = `Saved, but some old games are still in your study. They go away on the next save. ${e.message}`; }
      return result;
    });
  }

  get(key) {
    return this.#serial(async () => {
      this.#ready();
      checkKey(key);
      const hash = await this.#hash(key), parts = partsOf(await this.#ours(), hash);
      if (!parts.length) return undefined;
      const row = await this.#open(hash, parts);
      if (row.key !== key) throw new WwdbError('damaged', 'This record belongs to another key.');
      return row.value;
    });
  }

  // Damaged records come back with an `error` in place of a value.
  list() {
    return this.#serial(async () => {
      this.#ready();
      const studies = await this.#ours(), rows = [];
      for (const title of new Set(partsOf(studies).map(p => p.hash))) {
        try { rows.push(await this.#open(title, partsOf(studies, title))); }
        catch (e) { if (!['damaged', 'unfinished', 'conflict'].includes(e.code)) throw e; rows.push({ title, code: e.code, error: e.message }); }
      }
      return rows;
    });
  }

  delete(key) {
    return this.#serial(async () => {
      this.#ready();
      checkKey(key);
      const parts = partsOf(await this.#ours(), await this.#hash(key));
      // Oldest first. If this stops halfway, an old value can't come back to life.
      await this.#remove(parts.sort((a, b) => a.save - b.save));
      return parts.length > 0;
    });
  }

  // Deletes a whole record by its title from list(), for broken records whose key can't be read.
  forget(title) {
    return this.#serial(async () => {
      this.#ready();
      const parts = partsOf(await this.#ours(), title);
      await this.#remove(parts.sort((a, b) => a.save - b.save));
      return parts.length > 0;
    });
  }

  // Removes the games of a save that never finished, by title from list(). An older complete version shows again.
  discard(title) {
    return this.#serial(async () => {
      this.#ready();
      const broken = newest(partsOf(await this.#ours(), title)).filter(v => !v.games);
      await this.#remove(broken.flatMap(v => v.parts));
      return broken.length > 0;
    });
  }

  // Deletes every WWDB game. Lichess has no API for deleting a study, so empty ones stay until the user removes them.
  // The cover goes last: without it, leftover records could not be opened.
  erase() {
    return this.#serial(async () => {
      this.#ready();
      const studies = await this.#ours();
      await this.#remove(partsOf(studies).sort((a, b) => a.save - b.save));
      await this.#remove([...chaptersNamed(studies, SETUP), ...chaptersNamed(studies, COVER)]);
      // Another window may have finished a save in the meantime. A new cover means a new database, which isn't ours to erase.
      const left = await this.#studies();
      if (!coversOf(left).length) await this.#remove(partsOf(left));
      this.lock();
      return studies.map(s => `${SITE}/study/${s.id}`);
    });
  }
  lock() { this.#vault = null; this.#cover = null; this.#user = null; this.#session++; }

  // ---------- internals ----------
  async #connect(passphrase) {
    if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
    this.lock();
    const session = this.#session;
    this.#user = (await this.#call('/api/account')).id;
    let studies = await this.#studies();
    if (coversOf(studies).length !== 1) { await this.#wait(SETTLE); studies = await this.#studies(); } // the list may be behind
    const { vault, id, games } = coversOf(studies).length ? await this.#unlock(passphrase, studies)
      : await this.#setUp(passphrase, studies).catch(async e => {
        // If the other window finished meanwhile, its database is the one to open.
        if (e.code !== 'conflict' || e.startOver || coversOf(studies = await this.#studies()).length !== 1) throw e;
        return this.#unlock(passphrase, studies);
      });
    if (session !== this.#session) throw new WwdbError('locked', 'Disconnected before the database was open.');
    this.#vault = vault; this.#cover = id; this.#coverGames = String(games);
  }

  // Makes the cover. One cover deleted after another window has used it would lose that window's records, so a
  // cover is never taken back. Each window first adds a marker game, then looks: if it sees anyone else's marker
  // or cover, it takes its own marker back and stops. Two windows can't both see nobody.
  async #setUp(passphrase, studies) {
    const id = hex(crypto.getRandomValues(new Uint8Array(4))), started = this.#now();
    const someone = list => coversOf(list).length || chaptersNamed(list, SETUP).some(c => {
      const [, other, time] = SETUP.exec(c.name);
      return other !== id && this.#now() - parseInt(time, 36) * 1000 < SETUP_AGE;
    });
    // Never add a new cover next to existing records: their salt would be lost.
    if (partsOf(studies).length) throw stuck('damaged', 'The cover game is missing, so these records cannot be unlocked. Start again, which deletes them.');
    if (someone(studies)) throw stuck('conflict', 'A set-up began in the last 10 minutes and has not finished. If it is running in another window, let it finish and connect again. Otherwise start again.');
    checkNewPassphrase(passphrase);
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES)), vault = await openVault(passphrase, salt);
    const games = encode(new Uint8Array([...salt, ...await vault.seal(new TextEncoder().encode('wwdb'), 'cover')]));
    const study = studies.find(s => room(s) > games.length) ?? await this.#createStudy(studies);
    const marker = await this.#import(study, [{ name: `WWDB setup ${id} ${Math.floor(started / 1000).toString(36)}`, moves: ['e4'] }]);
    const now = await this.#studies();
    if (someone(now) || partsOf(now).length || this.#now() - started > LONGEST_SETUP) {
      await this.#remove(marker);
      throw new WwdbError('conflict', 'Another window is setting up this database too, or this took too long. Connect again.');
    }
    await this.#import(study, games.map((moves, i) => ({ name: `WWDB cover ${id} ${i + 1}of${games.length} (do not delete)`, moves })));
    let seen = await this.#studies();
    if (!coversOf(seen).length) { await this.#wait(SETTLE); seen = await this.#studies(); }
    await this.#remove(chaptersNamed(seen, SETUP)).catch(e => { if (e.code === 'auth') throw e; }); // harmless once there is a cover
    if (coversOf(seen).length > 1) throw twice();
    if (coversOf(seen)[0]?.id !== id) throw new WwdbError('conflict', 'Lichess does not show the new database yet. Wait a minute and connect again.');
    return { vault, id, games };
  }

  // Finds the cover this passphrase opens. Several only appear if Lichess hid one window's set-up from another,
  // or if someone copied one. Then the one the records use is kept.
  async #unlock(passphrase, studies) {
    const all = coversOf(studies), saved = partsOf(studies), open = [];
    if (all.length > 1 && !saved.length) throw twice();
    for (const cover of all) {
      const bytes = bytesOf(cover);
      if (!bytes) throw stuck('damaged', 'The cover game was changed or damaged, so these records cannot be unlocked. Start again, which deletes them.');
      const vault = await openVault(passphrase, bytes.slice(0, SALT_BYTES));
      if (await vault.open(bytes.slice(SALT_BYTES), 'cover').then(() => true, () => false)) open.push({ vault, id: cover.id, games: cover.games, opens: 0 });
    }
    if (!open.length) throw new WwdbError('passphrase', 'Wrong passphrase, or the cover game was changed.');
    if (all.length === 1) return open[0];
    for (const hash of new Set(saved.map(p => p.hash))) for (const v of newest(saved.filter(p => p.hash === hash))) if (v.games) for (const o of open) {
      try { await o.vault.open(decode(v.games), context(v)); o.opens++; } catch { /* saved under another cover */ }
    }
    const used = open.filter(o => o.opens);
    if (used.length !== 1) throw new WwdbError('damaged', 'This database has several covers and WWDB cannot tell which one is right. Nothing was changed.');
    await this.#remove(chaptersNamed(studies, COVER).filter(c => COVER.exec(c.name)[1] !== used[0].id));
    return used[0];
  }

  #ready() { if (!this.#vault) throw new WwdbError('locked', 'Connect first.'); return this.#vault; }
  // The studies, as long as this is still the database that was opened.
  async #ours() {
    const found = await this.#studies();
    if (!this.#covered(found)) throw new WwdbError('conflict', 'This database was erased or set up again in another window. Connect again.');
    return found;
  }
  #covered(found) { return coversOf(found).length === 1 && coversOf(found)[0].id === this.#cover; }
  #serial(job) { const run = this.#queue.then(job); this.#queue = run.catch(() => {}); return run; }
  async #hash(key) { return (await this.#ready().tabName(key)).slice('art-'.length); }

  async #open(title, parts) {
    const versions = newest(parts);
    if (versions.length > 1) throw new WwdbError('conflict', 'Two windows saved this record at once. Save it again.');
    const [v] = versions, vault = this.#ready();
    if (!v.games) throw new WwdbError('unfinished', 'Some games of this record are missing. A save was interrupted, or a chapter was deleted.');
    try {
      const { k, v: value } = JSON.parse(new TextDecoder().decode(await vault.open(decode(v.games), context(v))));
      return { title, key: k, value };
    } catch { throw new WwdbError('damaged', 'These games were changed or damaged.'); }
  }

  // Every WWDB study with its chapters, oldest first.
  async #studies() {
    if (!this.#user) throw new WwdbError('locked', 'Connect first.'); // disconnected while waiting
    const lines = await this.#call(`/api/study/by/${encodeURIComponent(this.#user)}`, { as: 'text' });
    const found = lines.split('\n').filter(l => l.trim()).map(l => JSON.parse(l)).filter(s => STUDY.test(s.name))
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    const studies = [];
    for (const { id, name } of found) {
      const pgn = await this.#call(`/api/study/${id}.pgn?comments=false&variations=false&clocks=false`, { as: 'text' });
      studies.push({ id, number: Number(STUDY.exec(name)[1]), chapters: parseStudy(pgn).map(c => ({ name: c.name, moves: c.moves, chapterId: c.id, studyId: id })) });
    }
    return studies;
  }

  async #createStudy(studies) {
    const number = Math.max(0, ...studies.map(s => s.number)) + 1;
    const { id } = await this.#call('/api/study', { method: 'POST', body: {
      name: `WWDB ${number}`, visibility: 'private', // always sent, because the docs disagree on the default
      computer: 'nobody', explorer: 'nobody', cloneable: 'nobody', chat: 'nobody',
      shareable: 'owner', // "nobody" would block our own reads
      sticky: 'false',
    } });
    return { id, number, chapters: [] };
  }

  // Adds the games as chapters. If Lichess refuses some of them, takes back the rest.
  async #import(study, games) {
    // Ask as a stranger first. Only a clear refusal proves the study is private.
    let seen;
    for (let attempt = 0; attempt < 3; attempt++) {
      seen = await this.#fetch(`${SITE}/api/study/${study.id}.pgn`, { cache: 'no-store' }).catch(() => null);
      if (seen?.status !== 429 || attempt === 2) break;
      this.#onWait(MINUTE * (attempt + 1));
      await this.#wait(MINUTE * (attempt + 1));
    }
    if (seen?.ok) throw new WwdbError('lichess', `Nothing was saved, because the study at ${SITE}/study/${study.id} isn't private. Make it private or delete it.`);
    if (![401, 403].includes(seen?.status)) throw new WwdbError('lichess', 'Nothing was saved, because WWDB could not confirm that the study is private. Try again in a minute.');
    const r = await this.#call(`/api/study/${study.id}/import-pgn`, { method: 'POST', body: { pgn: joinPgn(games.map(g => toPgn(g.name, g.moves))) } });
    const added = (r.chapters ?? []).map(c => ({ studyId: study.id, chapterId: c.id }));
    if (r.error || added.length !== games.length) {
      await this.#remove(added);
      throw new WwdbError('lichess', `Nothing was saved. ${r.error ?? 'Lichess kept only some of the games.'}`);
    }
    return added;
  }

  async #remove(chapters) {
    for (const c of chapters) await this.#call(`/api/study/${c.studyId}/${c.chapterId}`, { method: 'DELETE', as: 'nothing', missingIsFine: true });
  }

  async #call(path, { method = 'GET', body, as = 'json', missingIsFine = false } = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = this.#getToken();
      if (!token) throw new WwdbError('auth', 'You are signed out of Lichess. Sign in again.');
      const dropped = () => new WwdbError('network', method === 'GET' ? 'Could not reach Lichess.' : 'The connection dropped during a change. Refresh the list to see if it went through.');
      let r;
      try {
        r = await this.#fetch(SITE + path, {
          method, cache: 'no-store', // an old copy could hide a change from another window
          headers: { Authorization: `Bearer ${token}` },
          body: body && new URLSearchParams(body),
        });
      } catch { throw dropped(); }
      if (r.ok || (missingIsFine && r.status === 404)) {
        if (as === 'nothing') return;
        try { return await r[as](); } catch { throw dropped(); }
      }
      // A 429 was never applied, so trying again is safe. Nothing else is retried.
      if (r.status === 429 && attempt < 2) {
        const ms = Math.max(MINUTE, Number(r.headers.get('Retry-After')) * 1000 || 0) * (attempt + 1);
        this.#onWait(ms);
        await this.#wait(ms);
        continue;
      }
      if (r.status === 401) throw new WwdbError('auth', 'Your Lichess login ended. Sign in again.');
      if (r.status === 429) throw new WwdbError('limit', 'Lichess is limiting requests. Its daily limits can take 24 hours to reset, so try again tomorrow.');
      const detail = await r.json().then(j => typeof j.error === 'string' ? j.error : '', () => '');
      if (method !== 'GET' && r.status >= 500) throw new WwdbError('lichess', `Lichess had a problem (${r.status}) during a change. Refresh the list to see if it went through.`);
      throw new WwdbError('lichess', `Lichess returned an error (${r.status}). ${detail}`.trim());
    }
  }
}

// Trouble that connecting again can't fix.
const stuck = (code, message) => Object.assign(new WwdbError(code, message), { startOver: true });
const twice = () => stuck('conflict', 'This database was set up twice at the same moment. It holds no records, so start again.');
const chaptersNamed = (studies, pattern) => studies.flatMap(s => s.chapters).filter(c => pattern.test(c.name));
const bytesOf = cover => { try { return decode(cover.games); } catch { return null; } };
const room = study => CHAPTERS_PER_STUDY - Math.max(1, study.chapters.length); // a new study starts with one empty chapter

// Every complete cover, oldest study first: { id, games }.
function coversOf(studies) {
  const covers = new Map();
  for (const c of studies.flatMap(s => s.chapters)) {
    const m = COVER.exec(c.name);
    if (!m) continue;
    if (!covers.has(m[1])) covers.set(m[1], { games: new Map(), of: Number(m[3]) });
    covers.get(m[1]).games.set(Number(m[2]), c.moves);
  }
  return [...covers].filter(([, { games, of }]) => games.size === of)
    .map(([id, { games }]) => ({ id, games: [...games.keys()].sort((a, b) => a - b).map(i => games.get(i)) }));
}

// Record chapters, for one record or for all of them.
function partsOf(studies, hash) {
  return studies.flatMap(s => s.chapters).flatMap(c => {
    const m = PART.exec(c.name);
    return m && (!hash || m[1] === hash) ? [{ ...c, hash: m[1], save: Number(m[2]), id: m[3], part: Number(m[4]), of: Number(m[5]) }] : [];
  });
}

// The versions holding the highest save number, normally one. `games` is null while any part is missing.
function newest(parts) {
  const save = Math.max(...parts.map(p => p.save)), versions = new Map();
  for (const p of parts.filter(p => p.save === save)) {
    if (!versions.has(p.id)) versions.set(p.id, { hash: p.hash, save, id: p.id, parts: [] });
    versions.get(p.id).parts.push(p);
  }
  return [...versions.values()].map(v => {
    const sorted = [...v.parts].sort((a, b) => a.part - b.part);
    const complete = sorted.length === sorted[0].of && sorted.every((p, i) => p.part === i + 1 && p.of === sorted.length);
    return { ...v, games: complete ? sorted.map(p => p.moves) : null };
  });
}
