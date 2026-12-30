// Bytes <-> cell colours. Three bytes make one cell: red, green, blue.
// Layout: 2-byte length, payload, zero padding to fill the last cell.

export function toPixels(bytes) {
  if (bytes.length > 0xffff) throw new Error('Too many bytes for one picture');
  const flat = new Uint8Array(Math.ceil((bytes.length + 2) / 3) * 3);
  flat[0] = bytes.length >> 8;
  flat[1] = bytes.length & 255;
  flat.set(bytes, 2);
  const cells = [];
  for (let i = 0; i < flat.length; i += 3) cells.push([flat[i], flat[i + 1], flat[i + 2]]);
  return { cells, columns: Math.ceil(Math.sqrt(cells.length)) };
}

export function fromPixels(cells) {
  const flat = Uint8Array.from(cells.flat());
  const length = (flat[0] << 8) | flat[1];
  const used = Math.ceil((length + 2) / 3);
  if (flat.length < 3 || used > cells.length) throw new Error('Picture is incomplete');
  if (flat.subarray(length + 2, used * 3).some(b => b)) throw new Error('Picture is damaged');
  return flat.slice(2, length + 2);
}
