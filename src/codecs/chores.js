// Bytes <-> chores with very specific deadlines. Each chore holds 3 bytes: 2 bits in its priority and
// 22 in its due time, which is some minute between 2030-01-01 00:00 and 2037-12-22 17:03.
// A 2-byte length comes first, and unused bytes must be zero.
//
// The words depend only on a chore's place in the list, never on the data. The number shows if a chore was
// moved or removed. Dates start years ahead, so that nothing is due soon, and end before January 2038, when
// some old clocks run out.
const SIZE = 3, MINUTE = 60_000, DAY = 1440;
const START = Date.UTC(2030, 0, 1);
// Decoration. Changing any of it breaks every record already saved.
const CHORES = [
  'Buy milk', 'Apologise to the plant', 'Defrost the soup', 'Fold the fitted sheet', 'Find the other sock', 'Water the cactus',
  'Return the library book', 'Descale the kettle', 'Look for the tape measure', 'Call the bank back', 'Alphabetise the spices',
  'Untangle the cables', 'Argue with the printer', 'Wash the good mug', 'Test the smoke alarm', 'Empty the crumb tray',
];
const words = i => `${CHORES[i % CHORES.length]} (chore ${i + 1})`;

// How many chores hold this many bytes.
export const choresFor = length => Math.ceil((length + 2) / SIZE);

// Returns [{ content, due, priority }]. `due` is the time on the wall clock, in no time zone.
export function encode(bytes) {
  if (bytes.length > 0xffff) throw new Error('Too many bytes');
  const data = new Uint8Array(choresFor(bytes.length) * SIZE);
  data.set([bytes.length >> 8, bytes.length & 255]);
  data.set(bytes, 2);
  return Array.from({ length: data.length / SIZE }, (_, i) => {
    const n = data[i * SIZE] << 16 | data[i * SIZE + 1] << 8 | data[i * SIZE + 2];
    return { content: words(i), due: new Date(START + (n >> 2) * MINUTE).toISOString().slice(0, 19), priority: (n & 3) + 1 };
  });
}

// The chores must be in the order the list shows them.
export function decode(chores) {
  const data = Uint8Array.from([...chores].flatMap(({ content, due, priority }, i) => {
    const wrong = what => { throw new Error(`Chore ${i + 1} ${what}`); };
    if (content !== words(i)) wrong('is missing, was moved or was reworded');
    if (![1, 2, 3, 4].includes(priority)) wrong('has no priority');
    const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d:00$/.test(due) ? Date.parse(`${due}Z`) : NaN;
    if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 19) !== due) wrong('has no clear due time');
    const at = (t - START) / MINUTE;
    if (at < 0 || at >= 2 ** 22) wrong('is due in the wrong decade');
    const n = at * 4 + priority - 1;
    return [n >> 16, n >> 8 & 255, n & 255];
  }));
  const length = (data[0] << 8) | data[1];
  if (!data.length || choresFor(length) !== data.length / SIZE) throw new Error('A chore is missing or extra');
  if (data.subarray(length + 2).some(b => b)) throw new Error('The last chore was changed');
  return data.slice(2, length + 2);
}

// The number in a chore's words, or 0 if this file did not write them.
const WORDS = new Set(CHORES);
export function numberOf(content) {
  const [, chore, number] = /^(.+) \(chore ([1-9]\d{0,4})\)$/.exec(content) ?? [];
  return WORDS.has(chore) ? Number(number) : 0;
}
