// Bytes <-> meetings, one a day. Start time in UTC minutes = byte * 5.
const DAY = 86_400_000;
const midnight = date => {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) throw new Error('Use a date such as 2027-01-01');
  return t;
};
export function encode(bytes, firstDay) {
  const start = midnight(firstDay);
  return Array.from(bytes, (b, i) => new Date(start + i * DAY + b * 300_000).toISOString());
}
export function decode(starts, firstDay) {
  const start = midnight(firstDay);
  return Uint8Array.from([...starts].map(s => Date.parse(s)).sort((a, b) => a - b), (t, i) => {
    const slot = (t - start - i * DAY) / 300_000;
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) throw new Error(`Day ${i + 1} is missing or was moved`);
    return slot;
  });
}
