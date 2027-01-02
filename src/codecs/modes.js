// Bytes <-> a folder of scripts. Each file is one bit: marked as runnable (100755) or not (100644).
// The first 16 files are the length and the last 16 a checksum, so a folder that lost, gained, swapped
// or changed a file is noticed here.
//
// A file's name depends only on its position, never on the data. Changing any of this breaks every record
// already saved.
export const RUN = '100755', PLAIN = '100644';
// Decoration, and part of the format.
const SCRIPTS = ['backup', 'deploy', 'fix-deploy', 'really-fix-deploy', 'rollback', 'do-not-run', 'run-this-first', 'temp', 'temp2', 'final', 'final-final', 'old', 'older', 'works-on-my-machine', 'ask-dave', 'friday'];
const EXTRA = 4; // bytes for the length and the checksum
export const MAX_BYTES = 1245; // numbers have four digits, so that the names sort in order

const nameOf = i => `${String(i + 1).padStart(4, '0')}-${SCRIPTS[i % SCRIPTS.length]}.sh`;
// True for the name of any file this format could write.
export const isOurs = path => { const i = Number(/^(\d{4})-/.exec(path)?.[1]) - 1; return i >= 0 && path === nameOf(i); };

// CRC-16/CCITT, as in the espresso format.
function checksum(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? crc << 1 ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}
const pair = n => [n >> 8, n & 255];

// Returns [{ path, mode }], in order of name.
export function encode(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error(`One folder holds up to ${MAX_BYTES} bytes`);
  const body = [...pair(bytes.length), ...bytes], all = [...body, ...pair(checksum(body))];
  return Array.from({ length: all.length * 8 }, (_, i) => ({ path: nameOf(i), mode: all[i >> 3] >> (7 - i % 8) & 1 ? RUN : PLAIN }));
}

export function decode(files) {
  if (!Array.isArray(files) || files.length % 8 || files.length < EXTRA * 8) throw new Error('A file is missing or extra');
  const all = new Uint8Array(files.length / 8);
  files.forEach(({ path, mode }, i) => {
    if (path !== nameOf(i)) throw new Error(`File ${i + 1} is missing, was moved or was renamed`);
    if (mode !== RUN && mode !== PLAIN) throw new Error(`${path} is not an ordinary file`);
    if (mode === RUN) all[i >> 3] |= 128 >> i % 8;
  });
  const body = all.slice(0, -2), [high, low] = all.slice(-2);
  if ((body[0] << 8 | body[1]) !== body.length - 2) throw new Error('This folder has the wrong number of files');
  if (checksum(body) !== (high << 8 | low)) throw new Error('A file has the wrong permission');
  return body.slice(2);
}
