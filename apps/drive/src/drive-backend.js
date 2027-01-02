// The Google Drive connector: one folder per record, full of empty folders called "New folder (17)".
// The data is when each of them was created and modified. The protocol is in src/connector.js.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, isOurs } from '../../../src/codecs/dates.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
// The small folders are folders too, so look for ours by name. Drive matches the start of a name, and every name
// that src/connector.js gives starts like this, before and after the rename.
const OURS = `mimeType = '${FOLDER}' and name contains 'WWDB' and trashed = false`;
const LOOKS = 6; // tries at getting a list that holds still
const AT_ONCE = 20; // folders asked about in one search, to keep the address short

// recordBytes: every small folder takes one request and holds six bytes. Encryption adds 29 bytes, so a full record is
// 48 folders. Google counts 50 units for each, and allows 325,000 a minute.
// dailyBytes: the WWDB limit for every platform. Google has no limit on requests a day.
// totalBytes: about 3,000 small folders at most, and more in the bin for 30 days. Google allows 500 million.
export const LIMITS = { recordBytes: 256, dailyBytes: 4096, totalBytes: 16 * 1024 };

export class DriveBackend extends PieceConnector {
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'drive'; }
  get title() { return 'Google Drive'; }
  get limits() { return LIMITS; }
  get url() { return 'https://drive.google.com/drive/my-drive'; }
  link(c) { return `https://drive.google.com/drive/folders/${c.id}`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }

  async containers() {
    const look = () => this.#list(OURS, 'id,name,ownedByMe');
    let { found, pages } = await look();
    // If another window bins a folder between two pages, the rest can move up and one gets skipped, so a saved record
    // would look deleted. But then the next look no longer has the binned one. So a list of several pages counts only
    // once the look after it has everything that it had. New folders and new names don't matter.
    for (let looks = 1; pages > 1; looks++) {
      if (looks === LOOKS) throw new WwdbError(this.platform, 'Your list of folders kept changing, so nothing was touched. Try again.');
      const before = found;
      ({ found, pages } = await look());
      if (before.every(f => found.some(g => g.id === f.id))) break;
    }
    if (found.some(f => /^WWDB /.test(f.name) && typeof f.ownedByMe !== 'boolean')) throw new WwdbError(this.platform, 'Google Drive did not say who owns a WWDB folder, so nothing was touched.');
    return found.filter(f => f.ownedByMe).map(({ id, name }) => ({ id, name }));
  }

  async create(name) {
    const { id } = await this.#send(`${DRIVE}?fields=id`, { name, mimeType: FOLDER });
    return { id, name };
  }

  async fill(c, bytes, done) {
    const folders = encode(bytes);
    for (const [i, { name, created, modified }] of folders.entries()) {
      // Both dates have to be there from the start, because Google doesn't say that a created date can be changed later.
      await this.#send(`${DRIVE}?fields=id`, { name, mimeType: FOLDER, parents: [c.id], createdTime: created, modifiedTime: modified });
      done(i + 1, folders.length);
    }
  }

  // The folders can come in any order and on any page. Their names and dates show whether all of them are there.
  async read(c) {
    const list = await this.#list(`'${c.id}' in parents and trashed = false`, 'id,name,mimeType,createdTime,modifiedTime', true);
    try {
      if (!list) throw new Error('The search does not know this folder'); // gone, or so new that the search is behind
      const { found } = list;
      if (found.some(f => f.mimeType !== FOLDER)) throw new Error('This folder holds something WWDB did not make');
      return decode(found.map(toPiece).sort((a, b) => numberOf(a) - numberOf(b)));
    } catch (e) {
      // Another window may have binned the whole record before or during the look.
      const { trashed } = await this.call(`${DRIVE}/${c.id}?fields=trashed`);
      throw trashed ? new WwdbError('missing', 'Google Drive no longer has this. The folder is in the bin.') : e;
    }
  }
  rename(c, name) { return this.#send(`${DRIVE}/${c.id}?fields=id,name`, { name }, 'PATCH'); }

  // Moves the folder to the Drive bin with everything in it, where Google keeps it for 30 days. One request, so a record
  // is never half gone. Never deletes for good: the user may have put something in the folder that WWDB can't see.
  async remove(c) {
    if (await this.#onlyOurs(c)) await this.call(`${DRIVE}/${c.id}?fields=id`, { ...json({ trashed: true }, 'PATCH'), missingIsFine: true });
  }
  // Looks in every folder before removing the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const c of containers) await this.#onlyOurs(c);
    await super.wipe(containers);
  }
  drawn(bytes) { return { folders: encode(bytes) }; }

  // Drive reports some rate limits as a 403.
  refusal(status, body) {
    if (status !== 403) return super.refusal(status, body);
    const why = [...body?.error?.errors ?? [], ...body?.error?.details ?? []].map(e => e.reason);
    const is = (...reasons) => reasons.some(r => why.includes(r));
    if (is('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) throw new WwdbError('auth', 'WWDB is missing the Google Drive permission. Connect again and leave the box ticked.');
    if (is('dailyLimitExceeded')) return 'spent';
    return is('rateLimitExceeded', 'userRateLimitExceeded') ? 'slow' : null;
  }

  // ---------- internals ----------
  // Every file that fits the search, or undefined if it is about a folder that is gone and that is fine.
  async #list(q, fields, missingIsFine = false) {
    const found = new Map(); // by id, because a file can move to the next page and be listed twice
    // A page can be short or even empty while more follow. Only a missing token means the end.
    for (let pageToken, pages = 1; ; pages++) {
      const page = await this.call(`${DRIVE}?${new URLSearchParams({ q, fields: `nextPageToken,incompleteSearch,files(${fields})`, pageSize: 1000, ...(pageToken && { pageToken }) })}`, { missingIsFine });
      if (!page) return undefined;
      if (page.incompleteSearch) throw new WwdbError(this.platform, 'Google Drive could not list every folder, so nothing was touched. Try again.');
      for (const f of page.files ?? []) found.set(f.id, f);
      if (!(pageToken = page.nextPageToken)) return { found: [...found.values()], pages };
    }
  }
  #send(url, body, method = 'POST') { return this.call(url, json(body, method)); }
  // True if everything that WWDB can see in the folder is its own, renamed folders included, and those are empty.
  // False if the folder is already gone. WWDB can't see what the user put there, except files that it made itself,
  // such as another record or the spreadsheet of the Sheets connector.
  async #onlyOurs(c) {
    const inside = async ids => this.#list(`(${ids.map(id => `'${id}' in parents`).join(' or ')}) and trashed = false`, 'id,name,mimeType,createdTime', true);
    const list = await inside([c.id]);
    if (!list) {
      const there = await this.call(`${DRIVE}/${c.id}?fields=trashed`, { missingIsFine: true });
      if (there && !there.trashed) throw new WwdbError(this.platform, `Google Drive does not show what is in the folder "${c.name}" yet, so WWDB did not remove it. Try again.`);
      return false;
    }
    let other = list.found.find(f => f.mimeType !== FOLDER || !isOurs(toPiece(f)));
    for (let i = 0; !other && i < list.found.length; i += AT_ONCE) {
      const deeper = await inside(list.found.slice(i, i + AT_ONCE).map(f => f.id));
      if (!deeper) throw new WwdbError(this.platform, `The folder "${c.name}" changed while WWDB looked inside, so WWDB did not remove it. Try again.`);
      other = deeper.found[0];
    }
    if (other) throw new WwdbError(this.platform, `The folder "${c.name}" also holds something WWDB did not put there, "${other.name}", so WWDB did not remove it. Move that somewhere else and try again.`);
    return true;
  }
}

const json = (body, method) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const toPiece = ({ name, createdTime, modifiedTime }) => ({ name, created: createdTime, modified: modifiedTime });
const numberOf = ({ name }) => Number(/\d+/.exec(name)?.[0] ?? Infinity);
