// One record on several platforms, so it survives losing one of them. Sits on top of the connectors.
//
//   mirror   the whole record on two or more platforms. Any one of them can give it back
//   parity   half on one platform, half on another, and the two halves XORed on a third. Any two rebuild it
//
// Each platform stores a "piece" as an ordinary encrypted record under the key "raid:<key>":
//   ['m1', save number, save id, members, value]
//   ['p1', save number, save id, members, length in bytes, base64 of this member's part]
// `members` has one letter for each platform, in order. Letters are part of the format, so never reuse one.
//
// The rule that keeps old values out: a save only succeeds once every member holds the new piece. So any
// piece that can still be read is from the last successful save, or from a newer one that did not finish.
import { WwdbError } from './errors.js';
import { checkKey, nextSave, pack, PREFIX } from './record.js';

export { PREFIX };
export const PARITY_PLATFORMS = 3;
const utf8 = new TextEncoder(), text = new TextDecoder('utf-8', { fatal: true });
const newId = () => crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const xor = (a, b) => a.map((x, i) => x ^ b[i]);
const and = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const damaged = why => new WwdbError('damaged', why);

// ---------- pieces ----------
// Two halves of equal length and their XOR. An odd last byte is padded, so the length is kept as well.
export function split(bytes) {
  const half = Math.ceil(bytes.length / 2), a = bytes.slice(0, half), b = new Uint8Array(half);
  b.set(bytes.slice(half));
  return [a, b, xor(a, b)];
}
// parts: three, of which one may be missing.
export function rebuild([a, b, p], length) {
  if (a && b && p && xor(a, b).some((x, i) => x !== p[i])) throw damaged('The three parts of this record do not fit together.');
  const first = a ?? xor(b, p), second = b ?? xor(a, p);
  return new Uint8Array([...first, ...second]).slice(0, length);
}

// One piece for each member, in order.
function cut(value, mode, version, members) {
  if (mode === 'mirror') return [...members].map(() => ['m1', ...version, members, value]);
  const bytes = utf8.encode(JSON.stringify(value));
  return split(bytes).map(part => ['p1', ...version, members, bytes.length, toBase64(part)]);
}
// What one platform returned -> a checked piece.
export function readPiece(stored, code) {
  const wrong = () => damaged('This is not a piece of a RAID record.');
  if (!Array.isArray(stored)) throw wrong();
  const [kind, save, id, members, ...rest] = stored;
  if (/^[mp]\d+$/.test(kind) && !['m1', 'p1'].includes(kind)) throw new WwdbError('version', 'This piece was saved by a newer version of WWDB.');
  if (!['m1', 'p1'].includes(kind) || !Number.isSafeInteger(save) || save < 1 || typeof id !== 'string' || !/^[0-9a-z]{1,7}$/.test(id)) throw wrong();
  if (typeof members !== 'string' || new Set(members).size !== members.length || !members.includes(code)) throw wrong();
  const base = { code, save, id, members, version: `${save}-${id}` };
  if (kind === 'm1') {
    if (members.length < 2 || rest.length !== 1) throw wrong();
    return { ...base, mode: 'mirror', value: rest[0] };
  }
  const [length, data] = rest;
  let part;
  try { part = fromBase64(data); } catch { throw wrong(); }
  if (members.length !== PARITY_PLATFORMS || rest.length !== 2 || !Number.isSafeInteger(length) || part.length !== Math.ceil(length / 2)) throw wrong();
  return { ...base, mode: 'parity', length, part };
}

// Pieces from any number of platforms -> the newest save that can be put together, or null if none can.
// `newer` is true if a later save left pieces behind without finishing.
export function assemble(pieces) {
  const saves = [...new Set(pieces.map(p => p.version))].map(v => pieces.filter(p => p.version === v));
  saves.sort(([a], [b]) => b.save - a.save || (a.id < b.id ? 1 : -1));
  for (const [i, group] of saves.entries()) {
    const { mode, members, version, save, id, length } = group[0];
    if (group.some(p => p.mode !== mode || p.members !== members || p.length !== length)) throw damaged('The pieces of this record disagree.');
    const found = { mode, members, version, save, id, newer: i > 0, holders: group.map(p => p.code) };
    if (mode === 'mirror') {
      if (new Set(group.map(p => JSON.stringify(p.value))).size > 1) throw damaged('The copies of this record disagree.');
      return { ...found, value: group[0].value };
    }
    if (group.length < 2) continue;
    const parts = [...members].map(code => group.find(p => p.code === code)?.part);
    try { return { ...found, value: JSON.parse(text.decode(rebuild(parts, length))) }; }
    catch (e) { throw e instanceof WwdbError ? e : damaged('The parts of this record do not make sense together.'); }
  }
  return null;
}

// ---------- the database ----------
// platforms() returns every platform WWDB knows: [{ code, name, limits, db }]. `db` is an open connector,
// or null while that platform isn't connected.
export class Raid {
  #platforms; #now; #queue = Promise.resolve();
  constructor({ platforms, now = () => Date.now() }) { this.#platforms = platforms; this.#now = now; }

  // on: the codes of the platforms to use. Resolves to { save, warning? }.
  put(key, value, { mode, on }) {
    return this.#serial(async () => {
      checkKey(key);
      pack(key, value, { recordBytes: Infinity }, 'RAID', true); // refuses values that would come back different
      const codes = [...on], known = this.#platforms();
      if (!['mirror', 'parity'].includes(mode)) throw new WwdbError('input', 'Choose mirror or parity.');
      if (new Set(codes).size !== codes.length || !codes.every(c => known.some(p => p.code === c))) throw new WwdbError('input', 'Choose each platform once.');
      if (mode === 'mirror' && codes.length < 2) throw new WwdbError('input', 'A mirror needs at least 2 platforms.');
      if (mode === 'parity' && codes.length !== PARITY_PLATFORMS) throw new WwdbError('input', `Parity needs exactly ${PARITY_PLATFORMS} platforms.`);

      const before = await this.#look(key);
      const members = codes.join(''), involved = new Set([...codes, ...before.flatMap(r => [...r.piece?.members ?? ''])]);
      const away = before.filter(r => involved.has(r.code) && !r.reached);
      if (away.length) throw new WwdbError('missing', `Nothing was saved. ${and(away.map(r => r.name))} can't be reached, and every platform that holds this record has to take part. ${away[0].error?.message ?? ''}`.trim());

      const version = [nextSave(this.#now(), before.flatMap(r => r.piece ? [r.piece.save] : [])), newId()];
      const pieces = cut(JSON.parse(JSON.stringify(value)), mode, version, members);
      const targets = codes.map((code, i) => ({ ...before.find(r => r.code === code), next: pieces[i] }));
      for (const t of targets) pack(PREFIX + key, t.next, t.limits, t.name, true); // a piece that is too big is refused before anything is written
      // Platforms that hold no good piece go first. Then a save that is cut off at any point, even several times
      // in a row, always leaves enough pieces of one version. After those, the fussiest platform goes first.
      const held = this.#holders(before), order = t => held.includes(t.code) ? 1 : 0;
      await this.#write(key, targets.sort((a, b) => order(a) - order(b) || a.limits.recordBytes - b.limits.recordBytes));

      // Another window may have saved the same record in between, so every platform is read once more.
      const mine = version.join('-'), after = await this.#look(key, codes), lost = after.filter(r => r.piece?.version !== mine);
      if (lost.length) {
        const why = lost.find(r => r.error)?.error;
        if (why && lost.every(r => r.error)) throw new WwdbError(why.code, `The save could not be checked on ${and(lost.map(r => r.name))}. Read the record to see if it went through. ${why.message}`);
        throw new WwdbError('conflict', 'This record was changed in another window at the same time. Read it to see which save won, then save again.');
      }
      const result = { save: mine };
      try { for (const r of before.filter(r => r.piece && !codes.includes(r.code))) await r.db.delete(PREFIX + key); }
      catch (e) { result.warning = `Saved, but an old piece is still on a platform you no longer use for this record. Save again to remove it. ${e.message}`; }
      return result;
    });
  }

  // Resolves to undefined, or to { value, mode, members, pieces, whole, newer }.
  //   pieces   [{ code, name, state, why }] for every member. state: 'good', 'old', 'gone', 'broken' or 'away'
  //   whole    whether every member holds its piece
  //   newer    whether a later save started but did not finish
  get(key) {
    return this.#serial(async () => {
      checkKey(key);
      const found = await this.#look(key), pieces = found.flatMap(r => r.piece ? [r.piece] : []), row = assemble(pieces);
      if (row) return describe(row, found);
      const away = found.filter(r => !r.reached), broken = found.filter(r => r.reached && r.error);
      if (!found.some(r => r.db)) throw new WwdbError('locked', 'Connect at least one platform first.');
      if (!pieces.length && !broken.length) {
        if (!away.length) return undefined;
        throw new WwdbError('missing', `None of the platforms WWDB can reach has this record. It may be on ${and(away.map(r => r.name))}.`);
      }
      throw new WwdbError(broken.length ? 'damaged' : 'missing', `Too few pieces of this record are left to rebuild it.${reasons([...broken, ...away.filter(r => pieces.some(p => p.members.includes(r.code)))])}`);
    });
  }

  // Writes missing, broken and old pieces again from the ones that are left. Resolves to the names it repaired.
  repair(key) {
    return this.#serial(async () => {
      checkKey(key);
      const found = await this.#look(key), row = assemble(found.flatMap(r => r.piece ? [r.piece] : []));
      if (!row) throw new WwdbError('damaged', 'Too few pieces of this record are left to repair it.');
      const all = cut(row.value, row.mode, [row.save, row.id], row.members), bad = describe(row, found).pieces.filter(p => p.state !== 'good');
      const away = bad.filter(p => p.state === 'away');
      if (away.length) throw new WwdbError('missing', `Nothing was repaired. Connect ${and(away.map(p => p.name))} first.`);
      await this.#write(key, bad.map(p => ({ ...found.find(r => r.code === p.code), next: all[row.members.indexOf(p.code)] })), 'repaired');
      const after = await this.#look(key, [...row.members]);
      if (after.some(r => r.piece?.version !== row.version)) throw new WwdbError('conflict', 'This record was changed in another window during the repair. Read it again.');
      return bad.map(p => p.name);
    });
  }

  // Resolves to true if there was anything to delete.
  delete(key) {
    return this.#serial(async () => {
      checkKey(key);
      const found = await this.#look(key), members = new Set(found.flatMap(r => [...r.piece?.members ?? '']));
      const away = found.filter(r => members.has(r.code) && !r.reached);
      // A piece left behind would bring the record back later.
      if (away.length) throw new WwdbError('missing', `Nothing was deleted. ${and(away.map(r => r.name))} may still hold a piece and can't be reached.`);
      const there = found.filter(r => r.piece || (r.reached && r.error)), done = [];
      for (const r of there) {
        try { await r.db.delete(PREFIX + key); done.push(r.name); }
        catch (e) { throw new WwdbError(e.code, `${done.length ? `Deleted from ${and(done)}, but not` : 'Not deleted'} from ${r.name}. Delete it again. ${e.message}`); }
      }
      return there.length > 0;
    });
  }

  // ---------- internals ----------
  // Reads this key's piece from every platform, or only from the given ones. One platform at a time.
  // reached is false if the platform isn't connected, didn't answer, or holds something this version can't judge.
  async #look(key, only = null) {
    const rows = [];
    for (const p of this.#platforms().filter(p => !only || only.includes(p.code))) rows.push(await this.#read(p, key));
    return rows;
  }
  async #read(p, key) {
    if (!p.db) return { ...p, reached: false, piece: null };
    try {
      const stored = await p.db.get(PREFIX + key);
      return { ...p, reached: true, piece: stored === undefined ? null : readPiece(stored, p.code) };
    } catch (error) { return { ...p, reached: ['damaged', 'unfinished'].includes(error.code), piece: null, error }; }
  }
  // The platforms holding the version that can be read now.
  #holders(found) {
    try { return assemble(found.flatMap(r => r.piece ? [r.piece] : []))?.holders ?? []; }
    catch { return []; } // nothing readable left to protect
  }
  async #write(key, targets, verb = 'saved') {
    const done = [];
    for (const t of targets) {
      try {
        const now = await this.#read(t, key);
        if (now.error && !now.reached) throw now.error;
        if (now.piece?.version !== t.piece?.version) throw new WwdbError('conflict', 'It was changed in another window.');
        await t.db.put(PREFIX + key, t.next, { raid: true });
        done.push(t.name);
      } catch (e) {
        throw new WwdbError(e.code, done.length ? `Only partly ${verb}: ${and(done)} took its piece, but ${t.name} did not. Try again. ${e.message}` : `${t.name} did not take its piece. ${e.message}`);
      }
    }
  }
  #serial(job) {
    const run = this.#queue.then(job);
    this.#queue = run.catch(() => {});
    return run;
  }
}

// Says how every member of a rebuilt record is doing.
// found: [{ code, name, reached, piece, error }]
export function describe(row, found) {
  const pieces = [...row.members].map(code => {
    const r = found.find(f => f.code === code) ?? { name: `Platform "${code}"`, reached: false };
    const state = !r.reached ? 'away' : r.error ? 'broken' : !r.piece ? 'gone' : r.piece.version === row.version ? 'good' : 'old';
    return { code, name: r.name, state, why: r.error?.message };
  });
  const { value, mode, members, newer } = row;
  return { value, mode, members, newer, pieces, whole: pieces.every(p => p.state === 'good') };
}
// The same from lists that were already read, so nothing is asked again.
// lists: [{ code, name, rows }], with rows as list() returns them, or null while the platform isn't connected.
// Resolves to [{ key, ...as get() }] or [{ key, code, error, pieces }] for a record that can't be put together.
export function overview(lists) {
  const mine = lists.map(l => ({ ...l, rows: l.rows && l.rows.filter(r => r.key?.startsWith(PREFIX)) }));
  const keys = [...new Set(mine.flatMap(l => l.rows?.map(r => r.key) ?? []))].sort();
  return keys.map(name => {
    const found = mine.map(({ rows, ...l }) => {
      const row = rows?.find(r => r.key === name);
      try { return { ...l, reached: Boolean(rows), piece: row ? readPiece(row.value, l.code) : null }; }
      catch (error) { return { ...l, reached: error.code === 'damaged', piece: null, error }; }
    });
    const key = name.slice(PREFIX.length), pieces = found.flatMap(r => r.piece ? [r.piece] : []);
    try {
      const row = assemble(pieces);
      if (row) return { key, ...describe(row, found) };
      const [newest] = pieces.sort((a, b) => b.save - a.save);
      return { key, code: 'missing', error: 'Too few pieces of this record are left to rebuild it.', pieces: newest ? describe({ ...newest, newer: false }, found).pieces : [] };
    } catch (e) { return { key, code: e.code, error: e.message, pieces: [] }; }
  });
}
const reasons = rows => rows.map(r => ` ${r.name}: ${r.error?.message ?? 'not connected.'}`).join('');
