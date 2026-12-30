// The database: one spreadsheet, one tab of pixel art per record.
// Every save is a single batchUpdate, which Google applies fully or not at all.
import { toPixels, fromPixels } from '../../../src/codecs/pixels.js';
import { openVault, SALT_BYTES } from '../../../src/vault.js';
import { WwdbError } from '../../../src/errors.js';
import { dailyCap, inMemory } from '../../../src/usage.js';
import { checkKey, checkNewPassphrase, pack } from '../../../src/record.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const COVER = 'cover (do not delete)';
const TAB = /^art-[0-9a-f]{24}$/;
export const LIMITS = { recordBytes: 4096, dailyBytes: 4096, totalBytes: 64 * 1024 };

const SETTLE = 3000; // pause before checking for another window's file
const MINUTE = 60_000; // Google asks for this long after a rate limit
const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => crypto.getRandomValues(new Uint32Array(1))[0] % 2_000_000_000 + 1;
// Trouble that connecting again can't fix.
const stuck = what => Object.assign(new WwdbError('damaged', `The cover picture is ${what}, so these records cannot be unlocked. Restore it from version history in Google Sheets. Otherwise start again, which moves this spreadsheet to the bin.`), { startOver: true });
const address = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;
const quote = title => `'${title.replaceAll("'", "''")}'`;

export class SheetsBackend {
  #getToken; #fetch; #wait; #onWait; #cap; #queue = Promise.resolve(); #vault = null; #session = 0; #cover = '';
  id = null;

  // `usage` remembers how much was saved today: { get(), set({ day, bytes }) }.
  constructor({ getToken, fetch: f = globalThis.fetch.bind(globalThis), wait = sleep, onWait = () => {}, usage = inMemory(), now = Date.now }) {
    this.#getToken = getToken; this.#fetch = f; this.#wait = wait; this.#onWait = onWait;
    this.#cap = dailyCap({ usage, now, limit: LIMITS.dailyBytes, platform: () => 'Google Sheets' });
  }
  get url() { return address(this.id); }

  // Finds the user's database, or creates it on first use. An error with `startOver` set means only startOver() can help.
  connect(passphrase) { return this.#serial(() => this.#connect(passphrase)); }

  // Moves a spreadsheet that can't be opened any more to the Drive bin, and sets up a new one.
  startOver(passphrase) {
    return this.#serial(async () => {
      if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
      checkNewPassphrase(passphrase); // before anything is deleted
      const id = await this.#findFile();
      this.lock();
      this.id = id;
      if (id && (await this.#tabs()).some(t => t.title === COVER) && await this.#readCover().catch(e => { if (e.startOver) return null; throw e; })) throw new WwdbError('conflict', 'This database can still be opened, so nothing was deleted. Connect instead.');
      if (id) await this.#call(`${DRIVE}/${id}?fields=id`, { trashed: true }, 'PATCH');
      await this.#connect(passphrase);
    });
  }

  async #connect(passphrase) {
    if (!passphrase) throw new WwdbError('passphrase', 'Enter a passphrase.');
    this.lock();
    const session = this.#session, unlock = (vault, bytes) => {
      if (session !== this.#session) throw new WwdbError('locked', 'Disconnected before the database was open.');
      this.#vault = vault; this.#cover = String(bytes);
    };
    const found = await this.#findFile();
    if (!found) checkNewPassphrase(passphrase); // before a file is made
    const made = found ? null : await this.#createFile();
    this.id = found ?? made.id;
    const tabs = await this.#tabs();
    if (tabs.some(t => t.title === COVER)) {
      const cover = await this.#readCover();
      const vault = await openVault(passphrase, cover.slice(0, SALT_BYTES));
      try { await vault.open(cover.slice(SALT_BYTES), 'cover'); }
      catch { throw new WwdbError('passphrase', 'Wrong passphrase, or the cover picture was changed.'); }
      unlock(vault, cover);
    } else {
      // Never put a new cover on a file that already holds records: their salt would be lost.
      if (tabs.some(t => TAB.test(t.title))) throw stuck('missing');
      checkNewPassphrase(passphrase);
      const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
      const vault = await openVault(passphrase, salt);
      const check = await vault.seal(new TextEncoder().encode('wwdb'), 'cover');
      // Only the blank tab of a file made just now may go. Anything else could be the user's own.
      const blank = made?.isNew ? tabs.map(t => ({ deleteSheet: { sheetId: t.id } })) : [];
      // If another window set this file up first, the duplicate name makes Google refuse this one.
      const cover = new Uint8Array([...salt, ...check]);
      try { await this.#batch([...paint(COVER, cover), ...blank]); }
      catch (e) { throw e.code === 'conflict' ? new WwdbError('conflict', 'Another window was setting up at the same time. Connect again.') : e; }
      unlock(vault, cover);
    }
  }

  // raid: only src/raid.js sets this. Without it, keys that belong to RAID records are refused.
  put(key, value, { raid = false } = {}) {
    return this.#serial(async () => {
      const vault = this.#ready(), plain = pack(key, value, LIMITS, 'Google Sheets', raid);
      this.#cap.check(plain.length);
      await this.#sameFile();
      // This window still has the key, but a new browser needs a cover it can read.
      if (String(await this.#readTab(COVER).catch(e => { if (e.code === 'damaged') return ''; throw e; })) !== this.#cover) throw new WwdbError('damaged', 'Nothing was saved. The cover picture was changed or damaged, so a new browser could not open this spreadsheet. Restore it from version history in Google Sheets, or copy your records and start again.');
      const title = await vault.tabName(key), sealed = await vault.seal(plain, title);
      const tabs = await this.#tabs();
      const old = tabs.find(t => t.title === title);
      const used = tabs.filter(t => TAB.test(t.title) && t !== old).reduce((n, t) => n + t.cells * 3, 0);
      if (used + sealed.length > LIMITS.totalBytes) throw new WwdbError('limit', 'The database is full. Delete a record first.');
      this.#cap.add(plain.length); // counted first, because a dropped save may still have landed
      // If another window changed this record first, the delete or the duplicate name fails and nothing is saved.
      await this.#batch([...(old ? [{ deleteSheet: { sheetId: old.id } }] : []), ...paint(title, sealed)]);
      await this.#sameFile('This save went into a spreadsheet that was moved to the bin at the same moment, so it is lost.');
      return { title, pixels: toPixels(sealed) };
    });
  }

  get(key) {
    return this.#serial(async () => {
      const vault = this.#ready();
      checkKey(key);
      await this.#sameFile();
      const title = await vault.tabName(key);
      if (!(await this.#tabs()).some(t => t.title === title)) return undefined;
      const row = await this.#openTab(title);
      if (row.key !== key) throw new WwdbError('damaged', 'This record belongs to another key.');
      return row.value;
    });
  }

  delete(key) { return this.#serial(async () => { const vault = this.#ready(); checkKey(key); return this.#forget(await vault.tabName(key)); }); }

  // Deletes a record by its title from list(), for broken records whose key can't be read.
  forget(title) { return this.#serial(async () => { this.#ready(); return this.#forget(title); }); }

  // Damaged records come back with an `error` in place of a value.
  list() {
    return this.#serial(async () => {
      this.#ready();
      await this.#sameFile();
      const titles = (await this.#tabs()).map(t => t.title).filter(t => TAB.test(t));
      if (!titles.length) return [];
      const pictures = await this.#readTabs(titles);
      return Promise.all(titles.map(async title => {
        try { return await this.#decode(title, pictures.get(title)); }
        catch (e) { if (e.code !== 'damaged') throw e; return { title, code: e.code, error: e.message }; }
      }));
    });
  }

  // Moves the spreadsheet to the user's Drive bin, where it can still be restored.
  trash() {
    return this.#serial(async () => {
      this.#ready();
      await this.#sameFile();
      await this.#call(`${DRIVE}/${this.id}?fields=id`, { trashed: true }, 'PATCH');
      this.lock();
    });
  }
  // The same as trash(), under the name every connector shares. Nothing is left to remove by hand.
  async erase() { await this.trash(); return []; }
  lock() { this.#vault = null; this.id = null; this.#session++; }

  // ---------- internals ----------
  #ready() { if (!this.#vault) throw new WwdbError('locked', 'Connect first.'); return this.#vault; }
  #serial(job) { const run = this.#queue.then(job); this.#queue = run.catch(() => {}); return run; }

  // Every WWDB spreadsheet outside the bin, oldest first. A page can be empty while more follow.
  async #files() {
    const ids = [];
    for (let pageToken = null; ;) {
      const page = await this.#call(`${DRIVE}?${new URLSearchParams({
        q: "appProperties has { key='wwdb' and value='1' } and trashed = false",
        fields: 'files(id),nextPageToken', orderBy: 'createdTime', pageSize: '10', ...(pageToken && { pageToken }),
      })}`);
      ids.push(...(page.files ?? []).map(f => f.id));
      if (!(pageToken = page.nextPageToken)) return ids;
    }
  }
  // The one that is set up, or else the oldest, so every window agrees. Never guesses between two databases.
  async #findFile() {
    const ids = await this.#files(), used = [];
    if (ids.length < 2) return ids[0] ?? null;
    for (const id of ids) if ((await this.#tabs(id)).some(t => t.title === COVER)) used.push(id);
    if (used.length > 1) throw new WwdbError('conflict', `There are ${used.length} WWDB spreadsheets in your Drive, and WWDB can't tell which one you want. Move all but one to the bin: ${used.map(address).join(' ')}`);
    return used[0] ?? ids[0];
  }
  // Another window may have moved this database to the bin, where Google would still accept changes.
  async #sameFile(lost = '') {
    if ((await this.#files()).includes(this.id)) return;
    throw new WwdbError('conflict', `${lost} This spreadsheet is no longer in your Drive. Connect again.`.trim());
  }
  // Resolves to { id, isNew }.
  async #createFile() {
    const { id } = await this.#call(`${DRIVE}?fields=id`, {
      name: "World's Worst Database",
      mimeType: 'application/vnd.google-apps.spreadsheet',
      appProperties: { wwdb: '1' },
    });
    await this.#wait(SETTLE); // another window may be doing the same
    const first = await this.#findFile() ?? id;
    if (first !== id) await this.#call(`${DRIVE}/${id}?fields=id`, { trashed: true }, 'PATCH'); // ours is still empty
    return { id: first, isNew: first === id };
  }

  async #forget(title) {
    await this.#sameFile();
    const tab = TAB.test(title) && (await this.#tabs()).find(t => t.title === title);
    if (tab) await this.#batch([{ deleteSheet: { sheetId: tab.id } }]);
    return Boolean(tab);
  }

  async #tabs(id = this.id) {
    const fields = 'sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))';
    const { sheets = [] } = await this.#call(`${SHEETS}/${id}?${new URLSearchParams({ fields })}`);
    // Google leaves out zero values, so the first tab can arrive without a sheetId.
    return sheets.map(({ properties: p }) => ({ id: p.sheetId ?? 0, title: p.title, cells: p.gridProperties.rowCount * p.gridProperties.columnCount }));
  }

  async #readTabs(titles) {
    const out = new Map();
    for (let i = 0; i < titles.length; i += 40) { // keeps the address short
      const q = new URLSearchParams({ fields: 'sheets(properties(title,gridProperties.columnCount),data.rowData.values.userEnteredFormat.backgroundColorStyle)' });
      titles.slice(i, i + 40).forEach(t => q.append('ranges', quote(t)));
      for (const s of (await this.#call(`${SHEETS}/${this.id}?${q}`)).sheets ?? []) out.set(s.properties.title, cellsOf(s));
    }
    return out;
  }
  async #readCover() {
    const bytes = await this.#readTab(COVER).catch(e => { throw e.code === 'damaged' ? stuck('damaged') : e; });
    if (bytes.length !== SALT_BYTES + 29 + 4) throw stuck('damaged'); // the salt, then "wwdb" encrypted
    return bytes;
  }
  async #readTab(title) {
    try { return fromPixels((await this.#readTabs([title])).get(title) ?? []); }
    catch (e) { throw e instanceof WwdbError ? e : new WwdbError('damaged', 'This picture was changed or damaged.'); }
  }
  async #openTab(title) { return this.#decode(title, (await this.#readTabs([title])).get(title)); }
  async #decode(title, cells) {
    const vault = this.#ready();
    try {
      const { k, v } = JSON.parse(new TextDecoder().decode(await vault.open(fromPixels(cells ?? []), title)));
      return { title, key: k, value: v };
    } catch { throw new WwdbError('damaged', 'This picture was changed or damaged.'); }
  }

  #batch(requests) { return this.#call(`${SHEETS}/${this.id}:batchUpdate`, { requests, includeSpreadsheetInResponse: false }); }

  async #call(url, body, method = body ? 'POST' : 'GET') {
    for (let attempt = 0; ; attempt++) {
      const token = this.#getToken();
      if (!token) throw new WwdbError('auth', 'Your Google login expired. Connect again.');
      const dropped = () => new WwdbError('network', body ? 'The connection dropped during a change. Refresh the list to see if it went through.' : 'Could not reach Google.');
      let r;
      try {
        r = await this.#fetch(url, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
          body: body && JSON.stringify(body),
        });
      } catch {
        throw dropped();
      }
      if (r.ok) try { return await r.json(); } catch { throw dropped(); }
      const { error = {} } = await r.json().catch(() => ({})), detail = error.message ?? '';
      // Drive reports some rate limits as a 403.
      const slow = r.status === 429 || (r.status === 403 && error.errors?.some(e => /^(user)?rateLimitExceeded$/i.test(e.reason)));
      // A rate-limited request was never applied, so retrying is safe. Server errors are retried for reads only.
      if (slow ? attempt < 3 : attempt < 5 && r.status >= 500 && method === 'GET') {
        const ms = slow ? Math.max(MINUTE, Number(r.headers.get('Retry-After')) * 1000 || 0) : Math.min(2 ** attempt * 1000, 32_000) + Math.random() * 1000;
        this.#onWait(ms);
        await this.#wait(ms);
        continue;
      }
      if (r.status === 401) throw new WwdbError('auth', 'Your Google login expired. Connect again.');
      if (slow) throw new WwdbError('limit', 'Google is limiting requests. Wait a minute and try again.');
      if (r.status === 400 && url.endsWith(':batchUpdate')) throw new WwdbError('conflict', `Nothing was saved. The record may have changed in another window. ${detail}`.trim());
      throw new WwdbError('google', `Google returned an error (${r.status}). ${detail}`.trim());
    }
  }
}

// Requests that add a tab and colour it in.
function paint(title, bytes) {
  const { cells, columns } = toPixels(bytes), sheetId = newId(), rows = [];
  for (let i = 0; i < cells.length; i += columns) {
    rows.push({ values: cells.slice(i, i + columns).map(([r, g, b]) => ({
      userEnteredFormat: { backgroundColorStyle: { rgbColor: { red: r / 255, green: g / 255, blue: b / 255 } } },
    })) });
  }
  const size = (dimension, endIndex) => ({ updateDimensionProperties: {
    range: { sheetId, dimension, startIndex: 0, endIndex }, properties: { pixelSize: 28 }, fields: 'pixelSize',
  } });
  return [
    { addSheet: { properties: { sheetId, title, gridProperties: { rowCount: rows.length, columnCount: columns, hideGridlines: true } } } },
    { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows, fields: 'userEnteredFormat.backgroundColorStyle' } },
    size('ROWS', rows.length), size('COLUMNS', columns),
  ];
}

// Google returns colours as decimals and leaves out zeros.
function cellsOf(sheet) {
  const columns = sheet.properties.gridProperties.columnCount, byte = v => Math.round((v ?? 0) * 255);
  return (sheet.data?.[0]?.rowData ?? []).flatMap(row => Array.from({ length: columns }, (_, i) => {
    const c = row.values?.[i]?.userEnteredFormat?.backgroundColorStyle?.rgbColor ?? {};
    return [byte(c.red), byte(c.green), byte(c.blue)];
  }));
}
