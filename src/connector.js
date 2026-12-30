// The database protocol shared by the platforms that store a record as a container full of
// pieces: Trello (lists of cards), Google Calendar (calendars of meetings), YouTube (playlists).
//
// These platforms have no all-or-nothing save for many pieces, but renaming one container is a
// single request. So a save fills a container under a temporary name, reads it back, compares
// every byte, and then renames it. Until that rename, nothing has changed.
//
//   WWDB writing <random id> <time>                                       not finished
//   WWDB cover <random id>                                                salt and passphrase check
//   WWDB <keyed hash of the record key>-<save number>-<random id>-<size>  a saved record
//
// Only the highest save number may ever be returned, and the whole name is authenticated.
import { WwdbError } from './errors.js';
import { openVault, SALT_BYTES } from './vault.js';
import { dailyCap, inMemory } from './usage.js';
import { checkKey, checkNewPassphrase, nextSave, pack } from './record.js';

const WRITING = /^WWDB writing ([0-9a-f]{8}) ([0-9a-z]{1,10})$/;
const COVER = /^WWDB cover ([0-9a-f]{8})$/;
const RECORD = /^WWDB ([0-9a-f]{24})-(\d{1,9})-([0-9a-f]{8})-(\d{1,5})$/;
const CHECK_BYTES = 4, COVER_BYTES = SALT_BYTES + CHECK_BYTES;
const SEAL_BYTES = 29; // what encryption adds: version, nonce and tag
const SETTLE = 3000;
const PATIENCE = [3000, 3000, 6000, 9000, 9000]; // pauses while a change is slow to show up in the platform's list
const MINUTE = 60_000;
// A save gives up long before another window treats it as abandoned, even if their clocks disagree by most of a day.
const LONGEST_SAVE = 30 * MINUTE, LONGEST_SETUP = 5 * MINUTE;
const LEFTOVER_AGE = 24 * 60 * MINUTE, SETUP_AGE = 10 * MINUTE;
const DAMAGED = 'This record was changed or damaged.';
const BROKEN = ['damaged', 'conflict', 'version']; // trouble with one record, not with the connection

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const join = (...parts) => new Uint8Array(parts.flatMap(p => [...p]));

export class PieceConnector {
  #getToken; #fetch; #onWait; #onProgress; #cap; #queue = Promise.resolve(); #vault = null; #cover = null; #session = 0; #recheck = null; #coverBytes = null; #cache;

  constructor({ getToken, fetch: f = globalThis.fetch.bind(globalThis), wait = sleep, onWait = () => {}, onProgress = () => {}, usage = inMemory(), now = () => Date.now(), cache = null }) {
    this.#getToken = getToken; this.#cache = cache; this.#fetch = f; this.#onWait = onWait; this.#onProgress = onProgress;
    this.wait = wait; this.now = now; this.usage = usage;
    this.#cap = dailyCap({ usage, now, limit: this.limits.dailyBytes, platform: () => this.title });
  }

  // ---------- what each platform supplies ----------
  // platform     short name, also used as the error code for anything unusual
  // title        name shown to people
  // limits       { recordBytes, dailyBytes, totalBytes }
  // url          where to see the database on the platform
  // containers() [{ id, name }] for every container WWDB could own; other names are ignored
  // create(name) { id, name }, private and empty
  // fill(container, bytes, done)  adds the pieces in order, calling done(count, total) after each
  // read(container)    the bytes. Throws a plain Error if the pieces make no sense
  // rename(container, name)       one request
  // remove(container)             one request if possible
  // authorise(token)              request headers
  async open() {}                       // finds or prepares whatever holds the containers
  async check(bytes, containers, replacing) {} // throws a 'limit' error if a save of this size can't fit
  link(container) { return this.url; }  // where to see one record
  drawn(bytes) { return {}; }           // what the app draws after a save
  async wipe(containers) { for (const c of containers) await this.remove(c); }
  // Says why the platform refused: 'slow' (wait and retry), 'spent' (out of quota today), 'auth', 'missing' or null.
  refusal(status, body) { return status === 429 ? 'slow' : status === 401 ? 'auth' : status === 404 ? 'missing' : null; }
  detail(body) { return typeof body === 'string' ? body.slice(0, 200) : body?.error?.message ?? body?.message ?? ''; }

  // ---------- the database ----------
  // Finds the user's database, or creates it on first use. An error with `startOver` set means only startOver() can help.
  connect(passphrase) { return this.#serial(() => this.#connect(passphrase)); }

  // Deletes a database that can't be opened any more, with whatever is left in it, and sets up a new one.
  startOver(passphrase) {
    return this.#serial(async () => {
      if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
      checkNewPassphrase(passphrase); // before anything is deleted
      await this.open();
      const found = await this.containers(), [cover, ...more] = covers(found);
      if (cover && (more.length ? records(found).length : (await this.read(cover).catch(keepOrNull))?.length === COVER_BYTES)) throw new WwdbError('conflict', 'This database can still be opened, so nothing was deleted. Connect instead.');
      // Another window may finish its own set-up at any moment, so look again before deleting and after every long wait.
      const recheck = async () => {
        const now = await this.containers().catch(e => { if (['missing', 'conflict'].includes(e.code)) return []; throw e; }); // already half deleted
        if ([...covers(now), ...records(now)].some(c => !found.some(f => f.id === c.id && f.name === c.name))) throw new WwdbError('conflict', 'Another window finished setting up this database, so WWDB stopped deleting. Connect instead.');
      };
      await recheck();
      this.#recheck = recheck;
      try { await this.wipe([...writing(found), ...bySave(records(found)), ...covers(found)]); } finally { this.#recheck = null; }
      await this.#connect(passphrase);
    });
  }

  // Resolves to { url, warning?, ...drawn }. A warning means the save worked but an old copy is still there.
  // raid: only src/raid.js sets this. Without it, keys that belong to RAID records are refused.
  put(key, value, { raid = false } = {}) {
    return this.#serial(async () => {
      const vault = this.#ready(), plain = pack(key, value, this.limits, this.title, raid);
      this.#cap.check(plain.length);

      const hash = await this.#hash(key), before = await this.#sweep(await this.#containers());
      // This window still has the key, but a new browser needs a cover it can read.
      if (!await this.#holds(covers(before)[0], this.#coverBytes)) throw new WwdbError('damaged', `Nothing was saved. The cover was changed or damaged, so a new browser could not open this database. Repair it in ${this.title}, or copy your records and start again.`);
      const all = records(before), old = all.filter(r => r.hash === hash);
      const save = nextSave(this.now(), old.map(r => r.save)), size = plain.length + SEAL_BYTES;
      if (all.filter(r => r.hash !== hash).reduce((n, r) => n + r.size, 0) + size > this.limits.totalBytes) throw new WwdbError('limit', 'The database is full. Delete a record first.');
      await this.check(size, before, old.length > 0);

      const name = `WWDB ${hash}-${save}-${newId()}-${size}`;
      const sealed = await vault.seal(plain, `${this.platform} ${name}`);
      this.#cap.add(plain.length); // counted first, because a failed save still used the platform
      const mine = await this.#write(sealed);
      const known = r => r.id === mine.id || old.some(o => o.id === r.id);
      const changed = 'This record was changed in another window.';
      // Look just before the commit too. A clash found here is easier to undo than one found afterwards.
      await this.#commit(mine, name, async () => { if (!records(await this.#containers()).filter(r => r.hash === hash).every(known)) throw new WwdbError('conflict', changed); });

      let after, covered;
      const landed = () => after.some(r => r.id === mine.id);
      try {
        const found = await this.#lookFor(mine, records);
        after = records(found).filter(r => r.hash === hash); covered = this.#covered(found);
      }
      catch (e) { throw new WwdbError(e.code, `The save could not be checked. Refresh the list to see if it went through. ${e.message}`); }
      // Without its cover, a record could never be opened again.
      if (!covered) throw await this.#stepBack(mine, 'This database was erased or set up again in another window. Connect again.');
      if (!after.every(known) || after.some(r => r.id !== mine.id && r.save >= save)) throw await this.#stepBack(mine, changed);
      if (!landed()) throw new WwdbError(this.platform, `${this.title} does not show the save yet. Refresh the list to see if it went through.`);

      const result = { url: this.link(mine), ...this.drawn(sealed) };
      await this.#keep({ name }, sealed);
      try { for (const r of bySave(after.filter(r => r.id !== mine.id))) { await this.#drop(r); await this.remove(r); } }
      catch (e) { result.warning = `Saved, but an old copy is still there. WWDB tries again on the next save. ${e.message}`; }
      return result;
    });
  }

  get(key) {
    return this.#serial(async () => {
      this.#ready();
      checkKey(key);
      const row = await this.#latest(await this.#hash(key), null, true);
      if (row && row.key !== key) throw new WwdbError('damaged', 'This record belongs to another key.');
      return row?.value;
    });
  }

  // Broken records come back with a `code` and an `error` in place of a value. Never uses the cache, so damage shows.
  list() {
    return this.#serial(async () => {
      this.#ready();
      const found = await this.#containers(), rows = [];
      for (const title of new Set(records(found).map(r => r.hash))) {
        try { const row = await this.#latest(title, found); if (row) rows.push(row); }
        catch (e) { if (!BROKEN.includes(e.code)) throw e; rows.push({ title, code: e.code, error: e.message }); }
      }
      return rows;
    });
  }

  delete(key) { return this.#serial(async () => { this.#ready(); checkKey(key); return this.#forget(await this.#hash(key)); }); }

  // Deletes a record by its title from list(), for broken records whose key can't be read.
  forget(title) { return this.#serial(async () => { this.#ready(); return this.#forget(title); }); }

  // Deletes everything WWDB made. The cover goes last: without it, leftover records could not be opened.
  erase() {
    return this.#serial(async () => {
      this.#ready();
      // Look again afterwards, because another window may have finished a save in the meantime.
      for (let found = await this.#containers(), round = 0; found.length && round < 3; round++) {
        for (const r of records(found)) await this.#drop(r);
        await this.wipe([...writing(found), ...bySave(records(found)), ...covers(found)]);
        found = await this.containers().catch(e => { if (e.code === 'missing') return []; throw e; });
        if (covers(found).length) break; // a new database, which isn't ours to erase
        found = records(found);
      }
      this.lock();
      return [];
    });
  }
  lock() { this.#vault = null; this.#cover = null; this.#session++; }

  // ---------- requests ----------
  // One request. Reads may be tried again. A write is tried again only if the platform clearly refused it.
  async call(url, { method = 'GET', headers = {}, body, as = 'json', missingIsFine = false } = {}) {
    const reading = method === 'GET';
    const unsure = (code, message) => Object.assign(new WwdbError(code, message), { unsure: true });
    for (let attempt = 0; ; attempt++) {
      const token = this.#getToken();
      if (!token) throw new WwdbError('auth', `Your ${this.title} login ended. Connect again.`);
      let r, text;
      try {
        // An old copy from the browser's cache could hide a change from another window.
        r = await this.#fetch(url, { method, body, cache: 'no-store', headers: { ...this.authorise(token), ...headers } });
        text = await r.text();
      } catch {
        if (reading && attempt < 2) { await this.wait(1000 * 2 ** attempt); continue; }
        if (reading) throw new WwdbError('network', `Could not reach ${this.title}.`);
        throw unsure('network', `The connection to ${this.title} dropped during a change.`);
      }
      let data = text;
      try { data = JSON.parse(text); } catch { if (r.ok && as === 'json') throw reading ? new WwdbError(this.platform, `${this.title} sent an unreadable reply.`) : unsure(this.platform, `${this.title} sent an unreadable reply.`); }
      if (r.ok) return as === 'json' ? data : undefined;
      const why = this.refusal(r.status, data);
      if (why === 'missing' && missingIsFine) return undefined;
      if (why === 'slow' && attempt < 2) {
        const ms = (Number(r.headers.get('Retry-After')) * 1000 || MINUTE) * (attempt + 1);
        this.#onWait(ms);
        await this.wait(ms);
        if (!reading) await this.#recheck?.();
        continue;
      }
      if (reading && r.status >= 500 && attempt < 2) { await this.wait(1000 * 2 ** attempt); continue; }
      const detail = this.detail(data);
      if (why === 'auth') throw new WwdbError('auth', `Your ${this.title} login ended. Connect again.`);
      if (why === 'slow') throw new WwdbError('limit', `${this.title} is limiting requests. Wait a few minutes and try again.`);
      if (why === 'spent') throw new WwdbError('limit', `${this.title} has no quota left today. Try again tomorrow. ${detail}`.trim());
      if (why === 'missing') throw new WwdbError('missing', `${this.title} no longer has this. ${detail}`.trim());
      const message = `${this.title} returned an error (${r.status}). ${detail}`.trim();
      throw !reading && r.status >= 500 ? unsure(this.platform, message) : new WwdbError(this.platform, message);
    }
  }

  // ---------- internals ----------
  #ready() { if (!this.#vault) throw new WwdbError('locked', 'Connect first.'); return this.#vault; }
  // The containers, as long as this is still the database that was opened.
  async #containers() {
    const found = await this.containers();
    if (!this.#covered(found)) throw new WwdbError('conflict', 'This database was erased or set up again in another window. Connect again.');
    return found;
  }
  #covered(found) { return covers(found).length === 1 && covers(found)[0].id === this.#cover; }
  #serial(job) { const run = this.#queue.then(job); this.#queue = run.catch(() => {}); return run; }
  async #hash(key) { return (await this.#ready().tabName(key)).slice('art-'.length); }

  // Fills a new container and checks it. Nothing counts as saved until #commit.
  async #write(bytes, longest = LONGEST_SAVE) {
    let c = null;
    const started = this.now();
    try {
      c = await this.create(`WWDB writing ${newId()} ${Math.floor(this.now() / 1000).toString(36)}`);
      await this.fill(c, bytes, (done, total) => this.#onProgress({ done, total }));
      if (!await this.#holds(c, bytes)) {
        await this.wait(SETTLE);
        if (!await this.#holds(c, bytes)) throw new WwdbError(this.platform, `${this.title} did not return the same pieces.`);
      }
      if (this.now() - started > longest) throw new WwdbError(this.platform, 'The save took too long, perhaps because this computer was asleep. Try again.');
      return c;
    } catch (e) { throw await this.#undo(c, e); }
  }
  async #holds(c, bytes) {
    try { return same(await this.read(c), bytes); }
    catch (e) { if (e instanceof WwdbError) throw e; return false; }
  }
  async #commit(c, name, vet) {
    try { await vet(); } catch (e) { throw await this.#undo(c, e); }
    try { await this.rename(c, name); }
    catch (e) {
      if (e.unsure) throw new WwdbError(e.code, `The save may not have gone through. Refresh the list to check. ${e.message}`);
      throw await this.#undo(c, e);
    }
  }
  // Takes back a save that clashed with another window.
  async #stepBack(mine, why) {
    try { await this.remove(mine); }
    catch (e) { return new WwdbError('conflict', `${why} This save could not be taken back, so refresh the list and save again. ${e.message}`); }
    return new WwdbError('conflict', `Nothing was saved. ${why}`);
  }
  // Takes back an unfinished container. If that fails too, a later save sweeps it up.
  async #undo(c, e) {
    if (c && e.code !== 'auth') await this.remove(c).catch(() => {});
    return e instanceof WwdbError ? new WwdbError(e.code, `Nothing was saved. ${e.message}`) : e;
  }

  // The containers, once the list shows this one's new name. Gives up after a while and returns what it saw.
  async #lookFor(c, kind) {
    for (let attempt = 0; ; attempt++) {
      const found = await this.containers();
      if (attempt === PATIENCE.length || kind(found).some(x => x.id === c.id)) return found;
      await this.wait(PATIENCE[attempt]);
    }
  }

  async #connect(passphrase) {
    if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
    this.lock();
    const session = this.#session;
    await this.open();
    let found = await this.containers();
    if (covers(found).length !== 1) { await this.wait(SETTLE); found = await this.containers(); } // the list may be behind
    const { cover, vault, bytes } = covers(found).length ? await this.#unlock(passphrase, found)
      : await this.#setUp(passphrase, found).catch(async e => {
        // If the other window finished meanwhile, its database is the one to open.
        if (e.code !== 'conflict' || e.startOver || covers(found = await this.containers()).length !== 1) throw e;
        return this.#unlock(passphrase, found);
      });
    if (session !== this.#session) throw new WwdbError('locked', 'Disconnected before the database was open.');
    this.#vault = vault; this.#cover = cover.id; this.#coverBytes = bytes;
  }

  // Makes the cover. Another window may be doing the same, and one cover deleted after someone has used it would
  // lose their records. So a finished cover is never taken back. Each window first shows an unfinished container,
  // then looks: if it sees anyone else's, it takes its own back. Two windows can't both see nobody.
  async #setUp(passphrase, found) {
    const someone = (list, mine) => covers(list).length || writing(list).some(w => w.id !== mine?.id && this.now() - w.time * 1000 < SETUP_AGE);
    // Never add a new cover next to existing records: their salt would be lost.
    if (records(found).length) throw stuck('damaged', `The cover is missing, so these records cannot be unlocked. Restore it in ${this.title} if you can. Otherwise start again, which deletes them.`);
    if (someone(found)) throw stuck('conflict', 'A set-up began in the last 10 minutes and has not finished. If it is running in another window, let it finish and connect again. Otherwise start again.');
    checkNewPassphrase(passphrase);
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES)), vault = await openVault(passphrase, salt), bytes = join(salt, await proof(vault));
    await this.check(bytes.length, found, false);
    const mine = await this.#write(bytes, LONGEST_SETUP);
    await this.#commit(mine, `WWDB cover ${newId()}`, async () => {
      const now = await this.containers();
      if (someone(now, mine) || records(now).length) throw new WwdbError('conflict', 'Another window is setting up this database too. Connect again.');
    });
    const seen = covers(await this.#lookFor(mine, covers));
    if (seen.length > 1) throw twice();
    if (!seen.length) throw new WwdbError('conflict', `${this.title} does not show the new database yet. Wait a minute and connect again.`);
    return { cover: mine, vault, bytes };
  }

  // Finds the cover this passphrase opens. Several covers only appear if someone copies one, or if a platform
  // hid one window's set-up from another. Then the one the records use is kept.
  async #unlock(passphrase, found) {
    const all = covers(found), saved = records(found), open = [];
    if (all.length > 1 && !saved.length) throw twice();
    for (const cover of all) {
      const bytes = await this.read(cover).catch(keepOrNull);
      if (bytes?.length !== COVER_BYTES) throw stuck('damaged', `The cover was changed or damaged, so these records cannot be unlocked. Repair it in ${this.title} if you can. Otherwise start again, which deletes them.`);
      const vault = await openVault(passphrase, bytes.slice(0, SALT_BYTES));
      if (same(await proof(vault), bytes.slice(SALT_BYTES))) open.push({ cover, vault, bytes, opens: 0 });
    }
    if (!open.length) throw new WwdbError('passphrase', 'Wrong passphrase, or the cover was changed.');
    if (all.length === 1) return open[0];
    for (const r of saved) for (const o of open) if (await this.#unseal(r.hash, r, o.vault).then(() => true, e => { if (e.code === 'damaged') return false; throw e; })) o.opens++;
    const used = open.filter(o => o.opens);
    // A cover copied by hand is the same cover.
    if (!used.length || used.some(o => !same(o.bytes, used[0].bytes))) throw new WwdbError('damaged', 'This database has several covers and WWDB cannot tell which one is right. Nothing was changed.');
    for (const c of all) if (c.id !== used[0].cover.id) await this.remove(c);
    return used[0];
  }

  async #sweep(found) {
    const now = this.now() / 1000, old = writing(found).filter(w => now - w.time > LEFTOVER_AGE / 1000);
    // A leftover that can't be removed does no harm, so it must not stop the save.
    for (const w of old) try { if (writing(await this.containers()).some(x => x.id === w.id)) await this.remove(w); }
    catch (e) { if (e.code === 'auth') throw e; }
    return found.filter(c => !old.some(w => w.id === c.id));
  }

  async #forget(hash) {
    const mine = bySave(records(await this.#containers()).filter(r => r.hash === hash));
    // Oldest first. If this stops halfway, an old value can't come back to life.
    for (const r of mine) { await this.#drop(r); await this.remove(r); }
    return mine.length > 0;
  }

  // The newest version of a record, or undefined. Looks again if another window replaced it mid-read.
  async #latest(hash, found = null, cached = false) {
    for (let attempt = 0; ; attempt++) {
      const mine = records(found ?? await this.#containers()).filter(r => r.hash === hash);
      if (!mine.length) return undefined;
      const save = Math.max(...mine.map(r => r.save)), newest = mine.filter(r => r.save === save);
      if (newest.length > 1) throw new WwdbError('conflict', 'This record exists twice, because two windows saved it at once or someone copied it. Save it again.');
      const kept = cached && await this.#recall(hash, newest[0]);
      if (kept) return kept;
      try { return await this.#unseal(hash, newest[0], undefined, cached); }
      catch (e) { if (e.code !== 'missing' || attempt) throw e; found = null; }
    }
  }
  async #unseal(title, r, vault = this.#ready(), keep = false) {
    const bytes = await this.#readOr(r, DAMAGED), row = await this.#open(title, r, bytes, vault);
    if (keep) await this.#keep(r, bytes);
    return row;
  }
  async #open(title, r, bytes, vault) {
    if (bytes.length !== r.size) throw new WwdbError('damaged', DAMAGED);
    try {
      const { k, v } = JSON.parse(new TextDecoder().decode(await vault.open(bytes, `${this.platform} ${r.name}`)));
      return { title, key: k, value: v };
    } catch { throw new WwdbError('damaged', DAMAGED); }
  }

  // ---------- the cache ----------
  // Holds records the way the platform does: encrypted, under their full name. The platform's list is still asked
  // every time and says which name is the newest, so an old entry is never looked at. The name is authenticated too,
  // so a damaged or swapped entry fails to open. It is then dropped, and the platform is read instead.
  // A cache that throws is treated as empty, because the platform always has the record.
  async #cached(does, r, ...more) { try { return await this.#cache?.[does](`${this.platform} ${r.name}`, ...more); } catch { return undefined; } }
  #keep(r, bytes) { return this.#cached('set', r, btoa(String.fromCharCode(...bytes))); }
  #drop(r) { return this.#cached('delete', r); }
  async #recall(title, r) {
    const kept = await this.#cached('get', r), vault = this.#ready();
    if (kept === undefined || kept === null) return null;
    try { return await this.#open(title, r, Uint8Array.from(atob(kept), c => c.charCodeAt(0)), vault); }
    catch { await this.#drop(r); return null; }
  }
  async #readOr(c, damaged) {
    try { return await this.read(c); }
    catch (e) { throw e instanceof WwdbError ? e : new WwdbError('damaged', damaged); }
  }
}

// Trouble that connecting again can't fix.
const stuck = (code, message) => Object.assign(new WwdbError(code, message), { startOver: true });
const twice = () => stuck('conflict', 'This database was set up twice at the same moment. It holds no records, so start again.');
const keepOrNull = e => { if (e instanceof WwdbError) throw e; return null; }; // null for pieces that make no sense

const matching = (pattern, build) => found => found.flatMap(c => { const m = pattern.exec(c.name); return m ? [{ ...c, ...build(m) }] : []; });
const writing = matching(WRITING, m => ({ time: parseInt(m[2], 36) }));
const records = matching(RECORD, m => ({ hash: m[1], save: Number(m[2]), size: Number(m[4]) }));
const covers = found => matching(COVER, () => ({}))(found).sort((a, b) => (a.name < b.name ? -1 : 1));
const bySave = list => [...list].sort((a, b) => a.save - b.save);

// A few bytes that only the right passphrase produces.
async function proof(vault) {
  const hex = (await vault.tabName('\0cover')).slice('art-'.length);
  return Uint8Array.from({ length: CHECK_BYTES }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}
