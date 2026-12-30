// The leaderboard. The slowest platform wins.
export const GB = 1e9;
const DAY = 86_400_000, YEAR = 365 * DAY;

// From docs/SPEC.md: the most each platform's published quota would allow.
export const CEILINGS = [
  { name: 'YouTube playlist', basis: '200 videos a day, about 1 byte each', bytesPerDay: 200 },
  { name: 'Lichess private studies', basis: '1,920 games a day, about 150 bytes each', bytesPerDay: 1920 * 150 },
  { name: 'Google Calendar text', basis: 'Another project’s reported 400 bytes a second. For comparison only: WWDB doesn’t store text', bytesPerDay: 400 * 86_400 },
];
export const timeForGb = bytesPerDay => GB / bytesPerDay * DAY;

// Totals for one platform. Only counts, times and the scrambled record names the platform already sees
// are kept, never record keys or contents.
export const addSave = (total, { bytes, ms, requests, pieces }) => ({
  ...total,
  saves: (total?.saves ?? 0) + 1, bytes: (total?.bytes ?? 0) + bytes, ms: (total?.ms ?? 0) + ms,
  requests: (total?.requests ?? 0) + requests, pieces: (total?.pieces ?? 0) + pieces,
});

export const addRead = (total, { bytes, ms }) => ({ ...total, readBytes: (total?.readBytes ?? 0) + bytes, readMs: (total?.readMs ?? 0) + ms });

// How long records last. kept: { [record title]: { at, seen, ok } }, where `at` is when it was saved and
// `ok` says whether it could still be read when it was last looked at.
// rows: what list() returned. saved: the key that was just saved, if any.
export function track(kept, rows, now, saved) {
  const next = {};
  for (const [title, was] of Object.entries(kept ?? {})) {
    const row = rows.find(r => r.title === title);
    next[title] = { at: was.at, seen: now, ok: Boolean(row && !row.error) };
  }
  for (const row of rows) if (!row.error && row.title && (!next[row.title] || row.key === saved)) next[row.title] = { at: now, seen: now, ok: true };
  return next;
}
// null while no record is that old.
export function lasted(kept, days) {
  const old = Object.values(kept ?? {}).filter(k => k.seen - k.at >= days * DAY);
  return old.length ? { of: old.length, ok: old.filter(k => k.ok).length } : null;
}

export const SHAME = ['No vote yet', 'Almost sensible', 'A little embarrassing', 'Embarrassing', 'Humiliating', 'I can never show my face again'];

// { platformId: total } -> rows, slowest first.
export const rank = totals => Object.entries(totals)
  .filter(([, t]) => t.saves > 0 && t.bytes > 0)
  .map(([id, t]) => ({
    id, saves: t.saves, bytes: t.bytes, msPerByte: t.ms / t.bytes, requestsPerByte: t.requests / t.bytes,
    piecesPerByte: t.pieces / t.bytes, gbMs: t.ms / t.bytes * GB,
    readMsPerByte: t.readBytes ? t.readMs / t.readBytes : null, after30: lasted(t.kept, 30), after90: lasted(t.kept, 90),
  }))
  .sort((a, b) => b.msPerByte - a.msPerByte);

export const short = n => n >= 100 ? Number(n.toPrecision(3)).toLocaleString('en-US') : String(Number(n.toPrecision(2)));
export function duration(ms) {
  for (const [size, name] of [[YEAR, 'year'], [DAY, 'day'], [3_600_000, 'hour'], [60_000, 'minute'], [1000, 'second']]) {
    if (ms >= size) { const n = short(ms / size); return `${n} ${name}${n === '1' ? '' : 's'}`; }
  }
  return `${short(ms)} ms`;
}
