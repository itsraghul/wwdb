// Bytes <-> the pressure and flow curves of one espresso shot, four samples a second.
// Every sample holds two bytes: pressure is 6.00 to 8.55 bar and flow is 1.00 to 3.55 ml/s, in steps of 0.01.
// The first sample is the length, the last is a checksum. An odd byte is followed by a zero.
// Changing any of this breaks every record already saved.
const INTERVAL = 0.25, STEPS = 100, PRESSURE = 600, FLOW = 100;
export const MAX_BYTES = 0xffff;

// CRC-16/CCITT. Catches a changed or swapped sample before the encryption does.
function checksum(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? crc << 1 ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}
const pair = n => [n >> 8, n & 255];

export function encode(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error(`One shot holds up to ${MAX_BYTES} bytes`);
  const body = [...pair(bytes.length), ...bytes, ...(bytes.length % 2 ? [0] : [])], all = [...body, ...pair(checksum(body))];
  const curve = (first, base) => Array.from({ length: all.length / 2 }, (_, i) => (base + all[i * 2 + first]) / STEPS);
  const pressure = curve(0, PRESSURE), flow = curve(1, FLOW);
  return { elapsed: pressure.map((_, i) => i * INTERVAL), pressure, flow };
}

export function decode({ elapsed, pressure, flow }) {
  if (![elapsed, pressure, flow].every(Array.isArray) || elapsed.length !== pressure.length || elapsed.length !== flow.length) throw new Error('The curves are missing or have different lengths');
  if (elapsed.length < 2) throw new Error('This shot is too short');
  const byte = (value, base, i) => {
    const step = Math.round(value * STEPS);
    // Only the exact number that was sent will do. Text, or a value rounded somewhere, is not.
    if (typeof value !== 'number' || step / STEPS !== value || step < base || step > base + 255) throw new Error(`Sample ${i + 1} is not one of ours`);
    return step - base;
  };
  const all = elapsed.flatMap((time, i) => {
    if (time !== i * INTERVAL) throw new Error(`Sample ${i + 1} is missing or was moved`);
    return [byte(pressure[i], PRESSURE, i), byte(flow[i], FLOW, i)];
  });
  const body = all.slice(0, -2), length = body[0] * 256 + body[1];
  if (checksum(body) !== all.at(-2) * 256 + all.at(-1)) throw new Error('This shot was changed');
  if (body.length !== 2 + length + length % 2 || (length % 2 && body.at(-1))) throw new Error('This shot has the wrong length');
  return Uint8Array.from(body.slice(2, 2 + length));
}
