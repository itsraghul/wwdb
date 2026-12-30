// Bytes <-> playlist. `alphabet` is a fixed list of 256 different video IDs.
function check(alphabet) {
  if (alphabet.length !== 256 || new Set(alphabet).size !== 256) throw new Error('The alphabet needs 256 different videos');
}
export function encode(bytes, alphabet) {
  check(alphabet);
  return Array.from(bytes, b => alphabet[b]);
}
export function decode(videos, alphabet) {
  check(alphabet);
  const index = new Map(alphabet.map((id, i) => [id, i]));
  return Uint8Array.from(videos, id => {
    if (!index.has(id)) throw new Error(`Unknown video: ${id}`);
    return index.get(id);
  });
}
