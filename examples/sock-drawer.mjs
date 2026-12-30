// The world's worst sock drawer: a database where every byte is a pair of socks that don't match.
// Run it twice with `node examples/sock-drawer.mjs`. The second run reads what the first one saved.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LocalBackend, checkFormat } from 'worlds-worst-database';

// 1. The disguise. 16 socks for the left foot times 16 for the right makes 256 pairs, one for each byte.
const SOCKS = ['black', 'white', 'grey', 'navy', 'red', 'striped', 'spotty', 'tartan', 'woolly', 'fluffy', 'sports', 'ankle', 'football', 'Christmas', 'inside-out', 'holey'];
export const socks = {
  encode: bytes => Array.from(bytes, b => ({ left: SOCKS[b >> 4], right: SOCKS[b & 15] })),
  decode: drawer => drawer.map(({ left, right }) => {
    const l = SOCKS.indexOf(left), r = SOCKS.indexOf(right);
    if (l < 0 || r < 0) throw new Error('That is not one of our socks');
    return l * 16 + r;
  }),
};

// 2. Check that nothing gets lost in the wash.
console.log(`The disguise survived ${await checkFormat(socks)} tests.`);

// 3. Use it. Encryption, damage checks and safe saves come with the database.
const FILE = 'sock-drawer.json';
const file = {
  get: () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []),
  set: list => writeFileSync(FILE, JSON.stringify(list, null, 1)),
};
const db = new LocalBackend({ format: socks, store: file, title: 'the sock drawer' });
await db.connect('make up your own passphrase');

console.log('Already in the drawer:', await db.get('cus_001') ?? 'nothing yet');
const { disguise } = await db.put('cus_001', { name: 'Asha', plan: 'pro', seen: new Date().toISOString() });
console.log(`Saved as ${disguise.length} odd pairs, starting with:`);
for (const { left, right } of disguise.slice(0, 5)) console.log(`  one ${left}, one ${right}`);
console.log('Read back:', await db.get('cus_001'));
