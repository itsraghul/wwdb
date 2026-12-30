// Turns a game into the text OGS stores, and reads it back.
// OGS keeps any text it is given, so everything that could mean another game is refused here.

// Fixed decoration, the same for every game. OGS's pages break without player names or a whole result.
const HEADER = 'FF[4]GM[1]SZ[19]PB[Black]PW[White]KM[6.5]RU[Japanese]RE[B+R]';
export const toSgf = moves => `(;${HEADER}${moves.map(m => `;${m[0]}[${m.slice(1)}]`).join('')})`;

// Stones that were placed instead of played, and marks that change whose turn it is or allow illegal moves.
const SETUP = ['AB', 'AW', 'AE', 'PL', 'KO'];

// Returns moves such as 'Bpd'. A pass comes back as 'B', which the codec refuses.
export function fromSgf(text) {
  const nodes = [];
  let at = 0;
  const wrong = why => new Error(`Not a WWDB game: ${why}`);
  const next = pattern => { // whitespace may stand between any two parts
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (m) at = pattern.lastIndex;
    return m;
  };
  if (!next(/[\s\uFEFF]*\(/y)) throw wrong('no game');
  while (next(/\s*;/y)) {
    const node = new Map();
    for (let name; (name = next(/\s*([A-Z]+)/y)?.[1]);) {
      const values = [];
      for (let value; (value = next(/\s*\[((?:[^\]\\]|\\[^])*)\]/y));) values.push(value[1]);
      if (!values.length || node.has(name)) throw wrong('a broken tag');
      node.set(name, values);
    }
    nodes.push(node);
  }
  if (!next(/\s*\)\s*$/y)) throw wrong('variations, several games or broken text');
  const [root, ...rest] = nodes;
  if (root?.get('SZ')?.join() !== '19') throw wrong('another board');
  if (nodes.some(n => SETUP.some(name => n.has(name)))) throw wrong('stones were placed by hand');
  if (nodes.some(n => n.has('HA') && n.get('HA').join() !== '0')) throw wrong('a handicap');
  if (root.has('B') || root.has('W')) throw wrong('a move before the start');
  return rest.map(n => {
    if (n.has('B') === n.has('W')) throw wrong('a step without exactly one move');
    const colour = n.has('B') ? 'B' : 'W';
    if (n.get(colour).length > 1) throw wrong('two moves in one step');
    return colour + n.get(colour)[0].trim();
  });
}
