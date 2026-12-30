// Bytes <-> shuffled decks. Each deck is an ordering of cards 0 to 51 and holds 28 bytes.
// A 2-byte length comes first, and unused bytes must be zero.
import { toBig, fromBig } from './bigint.js';
const SIZE = 28;
const full = () => Array.from({ length: 52 }, (_, i) => i);
export const cardName = c => ['A', 2, 3, 4, 5, 6, 7, 8, 9, 10, 'J', 'Q', 'K'][c % 13] + '♠♥♦♣'[Math.floor(c / 13)];

export function encode(bytes) {
  if (bytes.length > 0xffff) throw new Error('Too many bytes');
  const data = new Uint8Array(Math.ceil((bytes.length + 2) / SIZE) * SIZE), decks = [];
  data.set([bytes.length >> 8, bytes.length & 255]);
  data.set(bytes, 2);
  for (let k = 0; k < data.length; k += SIZE) {
    let n = toBig(data.subarray(k, k + SIZE));
    const digits = [], pool = full();
    for (let i = 1n; i <= 52n; i++) { digits.push(Number(n % i)); n /= i; }
    decks.push(digits.reverse().map(d => pool.splice(d, 1)[0]));
  }
  return decks;
}
export function decode(decks) {
  const data = Uint8Array.from(decks.flatMap(deck => {
    const pool = full();
    let n = 0n;
    if (deck.length !== 52) throw new Error('A deck needs 52 cards');
    deck.forEach((card, i) => {
      const at = pool.indexOf(card);
      if (at < 0) throw new Error('A card is repeated or unknown');
      pool.splice(at, 1);
      n = n * BigInt(52 - i) + BigInt(at);
    });
    return [...fromBig(n, SIZE)];
  }));
  const length = (data[0] << 8) | data[1];
  if (!data.length || Math.ceil((length + 2) / SIZE) !== decks.length) throw new Error('A deck is missing or extra');
  if (data.subarray(length + 2).some(b => b)) throw new Error('The deck is damaged');
  return data.slice(2, length + 2);
}
