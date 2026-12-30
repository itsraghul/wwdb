// Bytes <-> chess games. Each position is a digit whose base is the number of legal moves.
// Returns a list of games; each game is a list of moves such as ['e4', 'c5'].
import { Chess } from 'chess.js';
import { toBig, fromBig } from './bigint.js';
export const MAX_PLIES = 300;

const legal = g => g.moves().sort(); // both directions must use this exact order

export function encode(bytes) {
  let n = toBig([1, ...bytes]); // the leading 1 protects leading zeros
  const games = [];
  while (n > 0n) {
    const g = new Chess();
    for (let ply = 0; n > 0n && ply < MAX_PLIES && !g.isGameOver(); ply++) {
      const moves = legal(g), base = BigInt(moves.length);
      g.move(moves[Number(n % base)]);
      n /= base;
    }
    games.push(g.history());
  }
  return games;
}

export function decode(games) {
  const digits = [];
  for (const game of games) {
    const g = new Chess();
    for (const san of game) {
      const moves = legal(g), i = moves.indexOf(san);
      if (i < 0) throw new Error(`Illegal move: ${san}`);
      digits.push([BigInt(i), BigInt(moves.length)]);
      g.move(san);
    }
  }
  let n = 0n;
  for (const [i, base] of digits.reverse()) n = n * base + i;
  const length = Math.ceil(n.toString(16).length / 2), all = fromBig(n, length);
  if (all[0] !== 1) throw new Error('Not a WWDB game');
  return all.slice(1);
}
