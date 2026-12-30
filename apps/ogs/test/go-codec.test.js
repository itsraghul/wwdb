import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encode, decode, positions, MAX_BYTES, SIZE } from '../../../src/codecs/go.js';
import { toSgf, fromSgf } from '../src/sgf.js';

const text = s => new TextEncoder().encode(s);
const at = move => [move.charCodeAt(1) - 97, move.charCodeAt(2) - 97];

// A second, slower rule book, written without looking at the codec's: a grid and plain flood fill.
function referee(moves) {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill('.')), played = new Set();
  let captured = 0;
  const flood = (x, y) => {
    const colour = grid[y][x], seen = new Set(), todo = [[x, y]];
    let free = 0;
    while (todo.length) {
      const [a, b] = todo.pop(), name = `${a},${b}`;
      if (seen.has(name)) continue;
      seen.add(name);
      for (const [c, d] of [[a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]]) {
        if (grid[d]?.[c] === '.') free++; else if (grid[d]?.[c] === colour) todo.push([c, d]);
      }
    }
    return { free, stones: [...seen].map(s => s.split(',').map(Number)) };
  };
  for (const [i, move] of moves.entries()) {
    const [x, y] = at(move), other = i % 2 ? 'B' : 'W';
    assert.equal(move[0], i % 2 ? 'W' : 'B');
    assert.equal(grid[y][x], '.', `${move} is on a stone`);
    assert.ok(!played.has(move.slice(1)), `${move} was played before`);
    played.add(move.slice(1));
    grid[y][x] = move[0];
    for (const [c, d] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) if (grid[d]?.[c] === other) {
      const { free, stones } = flood(c, d);
      if (!free) for (const [a, b] of stones) { grid[b][a] = '.'; captured++; }
    }
    assert.ok(flood(x, y).free, `${move} is suicide`);
  }
  return captured;
}

test('go round trips, and every game is legal', () => {
  let captured = 0;
  for (const size of [0, 1, 2, 20, 54, 129, 189, MAX_BYTES]) for (const fill of [0, 255, null, null]) {
    const b = fill === null ? new Uint8Array(randomBytes(size)) : new Uint8Array(size).fill(fill), moves = encode(b);
    captured += referee(moves);
    assert.deepEqual(decode(moves), b, `${size} bytes`);
    assert.deepEqual(fromSgf(toSgf(moves)), moves);
  }
  assert.ok(captured > 0, 'some games had captures');
  assert.throws(() => encode(new Uint8Array(MAX_BYTES + 1)), /Too many/);
});

test('go output is unchanged, so saved games stay readable', () => {
  assert.deepEqual(encode(text('Asha')), ['Brp', 'Wjo', 'Bdl', 'Wbg']);
  // Long enough to have captures, so it also pins what counts as legal after them.
  const long = encode(Uint8Array.from({ length: MAX_BYTES }, (_, i) => i * 37 % 251));
  assert.ok(referee(long) > 0);
  assert.equal(long.length, KNOWN.length);
  assert.equal(long.slice(0, 6).concat(long.slice(-6)).join(' '), KNOWN.ends);
});
const KNOWN = { length: 201, ends: 'Blh Wel Bjk Wec Beb Wbm Wbc Bdp Wdn Boc Wds Bka' };

test('a 100-byte record is an ordinary game', () => {
  for (let i = 0; i < 20; i++) assert.equal(encode(new Uint8Array(randomBytes(129))).length, 126);
});

// White at bb, surrounded: B ab, ba, cb, bc. The other white stones are far away.
const capture = ['Bab', 'Wbb', 'Bba', 'Wss', 'Bcb', 'Wsq', 'Bbc'];
test('illegal games are refused', () => {
  const moves = encode(text('hello')), used = moves[0].slice(1);
  const bad = {
    'nothing at all': [],
    'a pass': [...moves, `${moves.length % 2 ? 'W' : 'B'}`],
    'a pass written as tt': [...moves, `${moves.length % 2 ? 'W' : 'B'}tt`],
    'the wrong colour': moves.with(1, 'B' + moves[1].slice(1)),
    'white first': moves.map(m => (m[0] === 'B' ? 'W' : 'B') + m.slice(1)),
    'the same point twice': [...moves.slice(0, 2), 'B' + used],
    'off the board': ['Btz'], 'not text': [undefined],
    'one move fewer': moves.slice(0, -1),
    'a point that was captured': [...capture, 'Wbb'],
    'suicide in the corner': ['Bab', 'Wss', 'Bba', 'Waa'],
  };
  for (const [what, game] of Object.entries(bad)) assert.throws(() => decode(game), Error, what);
  assert.throws(() => decode(bad['a point that was captured']), /Illegal or repeated/);
  assert.throws(() => decode(bad['suicide in the corner']), /Illegal or repeated/);
  // An extra stone on the first free point would be the digit zero, which changes nothing in the number.
  assert.throws(() => decode([...moves, `${moves.length % 2 ? 'W' : 'B'}aa`]), /missing or extra/);
});

test('a stone that captures is legal where it would otherwise be suicide', () => {
  // Black fills aa: no empty neighbour, but it takes both white stones, ba and ab.
  const game = ['Bca', 'Wba', 'Bbb', 'Wab', 'Bac', 'Wss', 'Baa'];
  referee(game);
  assert.throws(() => decode(game), /missing or extra|Not a WWDB game/, 'legal, though it holds no record');
});

test('positions show each stone as it lands, and captured ones leave the board', () => {
  const shown = positions(capture), last = shown.at(-1), point = name => (name.charCodeAt(1) - 97) * SIZE + name.charCodeAt(0) - 97;
  assert.equal(shown.length, capture.length + 1);
  assert.ok(shown[0].stones.length === 361 && shown[0].stones.every(s => s === null));
  assert.equal(shown[2].stones[point('bb')], 'W'); assert.equal(last.stones[point('bb')], null);
  assert.equal(last.stones[point('bc')], 'B'); assert.equal(last.last, point('bc'));
});

test('an SGF with anything but one plain game is refused', () => {
  const moves = encode(text('hello')), sgf = toSgf(moves), clean = decode(moves);
  assert.deepEqual(decode(fromSgf(sgf)), clean);
  // What an editor or OGS might add without changing the game.
  const second = `;${moves[1][0]}[${moves[1].slice(1)}]`;
  for (const fine of [
    `\uFEFF ${sgf}\n`, sgf.replaceAll(';', '\n;\n'), sgf.replace('GM[1]', 'GM[1]HA[0]AP[Editor:1]C[a \\] ; (B[aa\\]) note]'),
    sgf.replace(second, `${second}C[nice]WL[12.5]LB[aa:1][bb:2]`), sgf.replace(second, second.replace('[', ' [')),
  ]) assert.deepEqual(decode(fromSgf(fine)), clean, fine);
  const bad = {
    'text': 'aaa\n', 'nothing': '', 'no closing bracket': sgf.slice(0, -1), 'two games': sgf + sgf,
    'a variation': sgf.replace(second, `(${second})(;W[aa])`), 'a nested game': sgf.replace(second, `(${second}`) + ')',
    'black stones placed': sgf.replace('GM[1]', 'GM[1]AB[aa]'), 'white stones placed': sgf.replace(second, `${second}AW[aa]`),
    'a stone taken off': sgf.replace(second, `;AE[aa]${second}`), 'a handicap': sgf.replace('GM[1]', 'GM[1]HA[2]'),
    'another board': sgf.replace('SZ[19]', 'SZ[13]'), 'no board': sgf.replace('SZ[19]', ''), 'two boards': sgf.replace('SZ[19]', 'SZ[19]SZ[13]'),
    'a move in the header': sgf.replace('GM[1]', 'GM[1]B[aa]'), 'two moves in a step': sgf.replace(second, `${second}B[aa]`),
    'two points for a move': sgf.replace(second, `${second}[aa]`), 'the turn changed': sgf.replace(second, `${second}PL[B]`),
    'an empty step': sgf.replace(second, `;${second}`), 'a pass': sgf.replace(/\)$/, `;${moves.length % 2 ? 'W' : 'B'}[])`),
  };
  for (const [what, game] of Object.entries(bad)) {
    assert.notEqual(game, sgf, what);
    assert.throws(() => decode(fromSgf(game)), Error, what);
  }
});
