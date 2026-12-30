// What the product site needs to know about each disguise. No page code here, so the tests can run it.
import { Chess } from 'chess.js';
import { cardName } from '../../src/codecs/deck.js';
import { openVault, SALT_BYTES } from '../../src/vault.js';
import { FORMATS } from '../wwdb/try-it.js';

const swap = (list, a, b) => list.map((x, i) => i === a ? list[b] : i === b ? list[a] : x);
const change = (list, at, to) => list.map((x, i) => i === at ? to(x) : x);

// format -> { as        the end of the sentence "Save this customer as …"
//             meddle(d) changes one small thing by hand: { data, said, marks: [selector, positions] }
//             words(d)  the first few pieces, as text }
export const DISGUISES = {
  chess: {
    as: 'a chess game',
    meddle(games) {
      // The last move of the last game that had another choice. Everything after it goes.
      const last = games.at(-1), g = new Chess();
      last.forEach(m => g.move(m));
      for (let at = last.length - 1; at >= 0; at--) {
        g.undo();
        const other = g.moves().find(m => m !== last[at]);
        if (other) return { data: [...games.slice(0, -1), [...last.slice(0, at), other]], said: `Someone played ${other} instead of ${last[at]}.`, marks: null };
      }
    },
    words: games => games[0],
  },
  playlist: {
    as: 'a playlist',
    meddle: v => ({ data: swap(v, 1, 2), said: 'Someone swapped the second and third video.', marks: ['.playlist li', [1, 2]] }),
    words: v => v.map(x => x.title),
  },
  calendar: {
    as: 'odd meetings',
    meddle: s => ({ data: change(s, 8, x => { const t = new Date(x), late = t.getUTCHours() < 12; return new Date(+t + (late ? 1 : -1) * 3_600_000).toISOString(); }), said: 'Someone moved the ninth meeting by an hour.', marks: ['.calendar p', [8]] }),
    words: s => s.map(x => x.slice(11, 16)),
  },
  pixels: {
    as: 'pixel art',
    meddle: p => ({ data: { ...p, cells: change(p.cells, 7, c => c.map(v => 255 - v)) }, said: 'Someone recoloured one cell.', marks: ['.pixels i', [7]] }),
    words: p => p.cells.map(c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')),
  },
  quiz: {
    as: 'a hard quiz',
    meddle: q => ({ data: change(q, 2, x => ({ ...x, correct: [x.options[x.correct[0] === x.options[0] ? 1 : 0]] })), said: 'Someone changed the answer to question 3.', marks: ['.quiz > li', [2]] }),
    words: q => q.map(x => x.correct.join(' + ')),
  },
  cards: {
    as: 'shuffled cards',
    meddle: d => ({ data: [swap(d[0], 4, 17), ...d.slice(1)], said: `Someone swapped ${cardName(d[0][4])} and ${cardName(d[0][17])}.`, marks: ['.deck span', [4, 17]] }),
    words: d => d[0].map(cardName),
  },
  go: {
    as: 'a game of Go',
    meddle: m => ({ data: m.slice(0, -1), said: 'Someone took the last stone off the board.', marks: null }),
    words: m => m.map(x => `${x[0] === 'B' ? 'Black' : 'White'} ${x.slice(1)}`),
  },
  espresso: {
    as: 'a bad espresso',
    meddle: s => ({ data: { ...s, pressure: change(s.pressure, 12, v => v > 7 ? 6 : 8.5) }, said: 'Someone changed the pressure three seconds in.', marks: null }),
    words: s => s.pressure.map((p, i) => `${p.toFixed(2)} bar, ${s.flow[i].toFixed(2)} ml/s`),
  },
};

// The real encryption and the real formats, with a passphrase made up on the spot and never shown or kept.
export async function openDemo() {
  const random = crypto.getRandomValues(new Uint8Array(16)).join('-');
  const vault = await openVault(random, crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
  return {
    lock: text => vault.seal(new TextEncoder().encode(text), 'site'),
    hide: (format, locked) => FORMATS[format].encode(locked),
    // Throws if anything was touched. It never returns a wrong value.
    find: async (format, data) => new TextDecoder('utf-8', { fatal: true }).decode(await vault.open(FORMATS[format].decode(data), 'site')),
  };
}

// ---------- how long it takes ----------
export const FILES = [
  { name: 'A text message', bytes: 160 }, { name: 'A selfie', bytes: 3e6 },
  { name: 'A film in HD', bytes: 5e9 }, { name: 'A full 256 GB phone', bytes: 256e9 },
];
const DAY = 86_400_000, YEAR = 365.2425 * DAY;
// How long a file takes at a daily limit, and when you would have had to start to finish now.
export function wait(bytes, dailyBytes, now) {
  const ms = bytes / dailyBytes * DAY, year = new Date(now).getUTCFullYear() - Math.round(ms / YEAR);
  const round = n => n >= 10_000 ? Number(n.toPrecision(3)) : n;
  return { ms, start: ms < YEAR ? null : year > 0 ? String(year) : `${round(1 - year).toLocaleString('en-US')} BC` };
}

// ---------- the plugs ----------
// A pretend platform for RAID: records in memory, and nothing else.
export function pretendPlatform() {
  const kept = new Map();
  return { get: async k => kept.get(k), put: async (k, v) => { kept.set(k, structuredClone(v)); }, delete: async k => kept.delete(k) };
}
