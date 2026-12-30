// Bytes <-> one game of Go on a 19x19 board. Each move is a digit whose base is the number of
// points it could be played on. Moves are written like 'Bpd': a colour, then column and row
// from the top left, as in SGF. Black starts and nobody ever passes.
//
// A point may be played on if nobody has played there before and the stone would not be suicide,
// counting points row by row from the top left. Changing any of this breaks saved games.
//
// Since no point is used twice, no position can repeat, so ko never comes up under any rules.
// Captures still matter, because they decide what is suicide.
import { toBig, fromBig } from './bigint.js';

export const SIZE = 19;
export const MAX_BYTES = 200; // 201 moves. In a measurement 300 random bytes still fitted, but late in a game legal points run short
const LETTERS = 'abcdefghijklmnopqrs';
const NEXT_TO = Array.from({ length: SIZE * SIZE }, (_, p) => {
  const x = p % SIZE;
  return [p >= SIZE && p - SIZE, x > 0 && p - 1, x < SIZE - 1 && p + 1, p < SIZE * (SIZE - 1) && p + SIZE].filter(q => q !== false);
});

function newBoard() {
  const stones = Array(SIZE * SIZE).fill(null), used = new Set();
  // The chain of stones at a point, and the empty points touching it.
  const chain = start => {
    const group = new Set([start]), free = new Set();
    for (const p of group) for (const q of NEXT_TO[p]) {
      if (!stones[q]) free.add(q); else if (stones[q] === stones[start]) group.add(q);
    }
    return { group, free };
  };
  // Not suicide: the stone has an empty neighbour, captures something, or joins a chain with another way out.
  const alive = (p, colour) => NEXT_TO[p].some(q => !stones[q] || (chain(q).free.size === 1) === (stones[q] !== colour));
  return {
    choices: colour => stones.flatMap((_, p) => (!used.has(p) && alive(p, colour) ? [p] : [])),
    stones: () => [...stones],
    play(p, colour) {
      stones[p] = colour;
      used.add(p);
      for (const q of NEXT_TO[p]) if (stones[q] && stones[q] !== colour) {
        const { group, free } = chain(q);
        if (!free.size) for (const dead of group) stones[dead] = null;
      }
    },
  };
}
const turn = i => (i % 2 ? 'W' : 'B');

// Every position of a game from encode(), for drawing: { stones: 361 of 'B', 'W' or null, last: the point just played }.
export function positions(moves) {
  const board = newBoard();
  return [{ stones: board.stones(), last: null }, ...moves.map(m => {
    const p = LETTERS.indexOf(m[2]) * SIZE + LETTERS.indexOf(m[1]);
    board.play(p, m[0]);
    return { stones: board.stones(), last: p };
  })];
}

export function encode(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error('Too many bytes for one game');
  let n = toBig([1, ...bytes]); // the leading 1 protects leading zeros
  const board = newBoard(), moves = [];
  while (n > 0n) {
    const colour = turn(moves.length), choices = board.choices(colour), base = BigInt(choices.length);
    if (base < 2n) throw new Error('This game ran out of legal moves');
    const p = choices[Number(n % base)];
    board.play(p, colour);
    moves.push(colour + LETTERS[p % SIZE] + LETTERS[Math.floor(p / SIZE)]);
    n /= base;
  }
  return moves;
}

export function decode(moves) {
  const board = newBoard(), digits = [];
  for (const [i, move] of moves.entries()) {
    const [, colour, x, y] = /^([BW])([a-s])([a-s])$/.exec(move) ?? [];
    if (!colour) throw new Error('A pass, or not a point on this board');
    if (colour !== turn(i)) throw new Error('The players did not take turns');
    const p = LETTERS.indexOf(y) * SIZE + LETTERS.indexOf(x), choices = board.choices(colour), at = choices.indexOf(p);
    if (at < 0) throw new Error(`Illegal or repeated move: ${move}`);
    digits.push([BigInt(at), BigInt(choices.length)]);
    board.play(p, colour);
  }
  if (!digits.length || digits.at(-1)[0] === 0n) throw new Error('A move is missing or extra'); // encode never ends on zero
  let n = 0n;
  for (const [at, base] of digits.reverse()) n = n * base + at;
  const data = fromBig(n, Math.ceil(n.toString(16).length / 2));
  if (data[0] !== 1) throw new Error('Not a WWDB game');
  return data.slice(1);
}
