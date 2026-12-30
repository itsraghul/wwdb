// ChessDB: a key-value store whose rows are legal chess games.
//   npm i chess.js && node chessdb.mjs     runs the demo against ./games
import { Chess } from 'chess.js';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAX_PLIES = 300;

// ---------- codec ----------
// The payload is one big number. Each position is a digit whose base is the number
// of legal moves, so nothing is lost to rounding down to whole bits. If a game ends
// (mate, stalemate, draw) or gets too long, the number carries on in the next game.
const legal = g => g.moves().sort();
const done = (g, ply) => ply >= MAX_PLIES || g.isGameOver();

export function encode(bytes) {
  let n = BigInt('0x01' + Buffer.from(bytes).toString('hex')); // 01 guards leading zeros
  const games = [];
  while (n > 0n) {
    const g = new Chess();
    for (let ply = 0; n > 0n && !done(g, ply); ply++) {
      const ms = legal(g), base = BigInt(ms.length);
      g.move(ms[Number(n % base)]);
      n /= base;
    }
    games.push(g.history());
  }
  return games;
}

export function decode(games) {
  const digits = [];
  for (const sans of games) {
    const g = new Chess();
    for (const san of sans) {
      const ms = legal(g), i = ms.indexOf(san);
      if (i < 0) throw new Error(`Illegal move ${san}`);
      digits.push([BigInt(i), BigInt(ms.length)]);
      g.move(san);
    }
  }
  let n = 0n;
  for (const [i, base] of digits.reverse()) n = n * base + i;
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  if (!hex.startsWith('01')) throw new Error('Corrupt payload');
  return Buffer.from(hex.slice(2), 'hex');
}

// ---------- PGN ----------
export const toPgn = sans => {
  const g = new Chess();
  sans.forEach(s => g.move(s));
  const result = g.isCheckmate() ? (g.turn() === 'w' ? '0-1' : '1-0') : g.isGameOver() ? '1/2-1/2' : '*';
  const body = sans.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
  return `[Event "ChessDB"]\n[Result "${result}"]\n\n${body} ${result}\n`;
};
export const fromPgn = pgn => { const g = new Chess(); g.loadPgn(pgn); return g.history(); };

// ---------- encryption (AES-256-GCM, 28 bytes overhead) ----------
const seal = (key, buf) => {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};
const open = (key, buf) => {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12)).setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
};

// ---------- where games live ----------
export class FileStore {
  constructor(dir = 'games') { this.dir = dir; mkdirSync(dir, { recursive: true }); }
  async save(pgn) { const id = randomBytes(6).toString('base64url'); writeFileSync(`${this.dir}/${id}.pgn`, pgn); return id; }
  async load(id) { return readFileSync(`${this.dir}/${id}.pgn`, 'utf8'); }
}
// Point this at your own lila instance. NOT TESTED against a live server.
export class LichessStore {
  constructor({ base = 'http://localhost:8080', token } = {}) { this.base = base; this.token = token; }
  async req(path, init = {}) {
    const headers = { ...(this.token && { Authorization: `Bearer ${this.token}` }), ...init.headers };
    const r = await fetch(this.base + path, { ...init, headers });
    if (!r.ok) throw new Error(`${r.status} on ${path}`); // on 429 stop and wait a minute
    return r;
  }
  async save(pgn) {
    const r = await this.req('/api/import', { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams({ pgn }) });
    return (await r.json()).id;
  }
  async load(id) {
    return (await this.req(`/game/export/${id}?clocks=false&evals=false&opening=false`, { headers: { Accept: 'application/x-chess-pgn' } })).text();
  }
}

// ---------- database ----------
// Games are immutable, so it works like git: updates write new games, the index is
// itself stored as games, and one root string finds everything.
export class ChessDB {
  constructor(store, passphrase) { this.store = store; this.key = scryptSync(passphrase, 'chessdb-v1', 32); this.index = {}; }
  async #write(value) {
    const ids = [];
    for (const sans of encode(seal(this.key, Buffer.from(JSON.stringify(value))))) ids.push(await this.store.save(toPgn(sans)));
    return ids; // one at a time on purpose
  }
  async #read(ids) {
    const games = [];
    for (const id of ids) games.push(fromPgn(await this.store.load(id)));
    return JSON.parse(open(this.key, decode(games)));
  }
  async put(k, v) { this.index[k] = await this.#write(v); return this.index[k]; }
  async get(k) { return Object.hasOwn(this.index, k) ? this.#read(this.index[k]) : undefined; }
  delete(k) { delete this.index[k]; } // forgets the pointer; the game itself stays
  async commit() { return (await this.#write(this.index)).join(','); }
  async checkout(root) { this.index = await this.#read(root.split(',')); return this; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const db = new ChessDB(new FileStore(), 'correct horse battery staple');
  await db.put('cus_001', { name: 'Asha Raman', email: 'asha@example.com', plan: 'pro', mrr: 49 });
  await db.put('cus_002', { name: 'Leo Park', email: 'leo@example.com', plan: 'free', mrr: 0 });
  await db.put('cus_002', { name: 'Leo Park', email: 'leo@example.com', plan: 'pro', mrr: 49 });
  const root = await db.commit();
  console.log('root:', root);
  const fresh = await new ChessDB(new FileStore(), 'correct horse battery staple').checkout(root);
  console.log(await fresh.get('cus_001'), await fresh.get('cus_002'));
}
