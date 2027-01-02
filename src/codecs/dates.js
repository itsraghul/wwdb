// Bytes <-> a folder full of empty folders. Six bytes per folder: three in the date it was created and
// three in the date it was modified, both in whole seconds.
//
// The name depends only on a folder's position. The position is also part of both dates, so two folders
// that swapped names are noticed, and so is a missing end. Every date is in the past, and no folder is
// modified before it was created. Any real change to a folder gives it a modified date after the last one used here.
const EACH = 3, GROUP = 2 * EACH, SPAN = 2 ** 24; // a date is its first day, plus 16 slots of 2^24 seconds (194 days)
// Changing any of these breaks every record already saved.
const CREATED = Date.UTC(2008, 0, 1) / 1000, MODIFIED = Date.UTC(2017, 0, 1) / 1000; // the ranges end in July 2016 and July 2025
const END = 0x80;

const nameOf = i => `New folder (${i + 1})`;
// Which slots a folder's two dates are in: seven bits of its position, and one for the last folder.
const markOf = (i, last) => (i % 128) * 2 + (last ? 1 : 0);
const toDate = (first, slot, bytes) => new Date((first + slot * SPAN + bytes.reduce((n, b) => n * 256 + b, 0)) * 1000).toISOString();
// The slot and the three bytes, or null for a date that encode() can't have made.
function fromDate(first, date) {
  const seconds = Date.parse(date) / 1000 - first, rest = seconds % SPAN;
  if (!Number.isInteger(seconds) || seconds < 0 || seconds >= 16 * SPAN) return null;
  return { slot: (seconds - rest) / SPAN, bytes: [rest >> 16, rest >> 8 & 255, rest & 255] };
}

// Returns [{ name, created, modified }]. There is always at least one, because the end of the bytes is marked with
// 0x80 and then zeros up to a whole folder.
export function encode(bytes) {
  const count = Math.floor(bytes.length / GROUP) + 1, padded = new Uint8Array(count * GROUP);
  padded.set(bytes); padded[bytes.length] = END;
  return Array.from({ length: count }, (_, i) => {
    const mark = markOf(i, i === count - 1), part = [...padded.subarray(i * GROUP, (i + 1) * GROUP)];
    return { name: nameOf(i), created: toDate(CREATED, mark >> 4, part.slice(0, EACH)), modified: toDate(MODIFIED, mark & 15, part.slice(EACH)) };
  });
}

// Needs the folders in the order of their numbers. Everything must be exactly what encode() made.
export function decode(folders) {
  if (!folders.length) throw new Error('There are no folders');
  const bytes = folders.flatMap(({ name, created, modified }, i) => {
    const wrong = what => { throw new Error(`Folder ${i + 1} ${what}`); };
    if (name !== nameOf(i)) wrong('is missing, was moved or was renamed');
    const a = fromDate(CREATED, created), b = fromDate(MODIFIED, modified);
    if (!a || !b) wrong('has a date that was changed');
    if ((a.slot << 4 | b.slot) !== markOf(i, i === folders.length - 1)) wrong('has the dates of another folder, or the last folder is missing');
    return [...a.bytes, ...b.bytes];
  });
  const end = bytes.findLastIndex(b => b !== 0);
  if (bytes[end] !== END || end < bytes.length - GROUP) throw new Error('The last folder was changed');
  return Uint8Array.from(bytes.slice(0, end));
}

// True for a folder that this file wrote, even if someone changed its name or its dates, but not both.
export const isOurs = ({ name = '', created }) => /^New folder \(\d+\)$/.test(name) || fromDate(CREATED, created) !== null;
