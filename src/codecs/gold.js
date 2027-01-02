// Bytes <-> a list of rewards with absurd prices. Six bytes to a price, in gold.
//
// The texts depend only on a reward's position, never on the data, and each is used once, so a moved
// or missing reward shows. Six bytes are less than 2^48. The last price has n + 1 times 2^48 added,
// where n is how many bytes it holds, so a list that lost its end shows too. Every price stays below
// 2^51, so it is a whole number that JSON, JavaScript and a database double all keep exactly.
const BYTES = 6, STEP = 2 ** 48;
// Decoration. Changing any of it breaks every record already saved.
const FIRST = 'One nap';
const THINGS = ['naps', 'biscuits', 'excuses', 'sighs', 'days off', 'hot baths', 'slices of cake', 'early nights', 'new pens', 'cancelled meetings', 'cups of tea', 'long weekends',
  'guilty pleasures', 'duvet days', 'snoozed alarms', 'second breakfasts', 'quiet evenings', 'silly hats', 'bad films', 'pairs of socks', 'smug looks', 'unread emails', 'walks to the fridge'];
const textOf = i => (i ? `${i + 1} ${THINGS[i % THINGS.length]}` : FIRST);

// Returns [{ text, price }]. Even no bytes make one reward.
export function encode(bytes) {
  return Array.from({ length: Math.max(1, Math.ceil(bytes.length / BYTES)) }, (_, i) => {
    const part = bytes.slice(i * BYTES, (i + 1) * BYTES), last = (i + 1) * BYTES >= bytes.length;
    return { text: textOf(i), price: part.reduce((n, b) => n * 256 + b, 0) + (last ? (part.length + 1) * STEP : 0) };
  });
}

export function decode(rewards) {
  if (!rewards.length) throw new Error('There are no rewards');
  return Uint8Array.from(rewards.flatMap(({ text, price }, i) => {
    const wrong = what => { throw new Error(`Reward ${i + 1} ${what}`); };
    if (text !== textOf(i)) wrong('is missing, was moved or was renamed');
    if (!Number.isSafeInteger(price) || price < 0) wrong('has a price that WWDB never sets');
    const mark = Math.floor(price / STEP), last = i === rewards.length - 1, size = last ? mark - 1 : BYTES;
    if (last ? size < 0 || size > BYTES || (!size && i) : mark) wrong(last ? 'is not the end of the list' : 'has the wrong price');
    let left = price % STEP;
    const bytes = Array.from({ length: size }, () => { const b = left % 256; left = Math.floor(left / 256); return b; }).reverse();
    return left ? wrong('has the wrong price') : bytes;
  }));
}

// True for a text that this file writes, in any position.
export const isOurs = text => text === FIRST || (/^[1-9]\d{0,5} /.test(text) && text === textOf(parseInt(text, 10) - 1));
