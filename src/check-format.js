// Tries a format on many inputs, and throws at the first one that comes back different.
// Resolves to the number of inputs tried. Run it before you trust a new format with anything.
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ');
const short = bytes => (bytes.length > 24 ? `${hex(bytes.slice(0, 24))} …` : hex(bytes));

export async function checkFormat({ encode, decode, maxBytes = 300 }) {
  const random = n => crypto.getRandomValues(new Uint8Array(n)), sizes = [1, 2, 3, 4, 7, 20, 28, 29, 64, 157, 300, maxBytes].filter(n => n <= Math.min(maxBytes, 300));
  const inputs = [
    ...sizes.flatMap(n => [random(n), random(n), new Uint8Array(n), new Uint8Array(n).fill(255)]), // zeros at the front are the first thing to get lost
    ...Array.from({ length: 256 }, (_, b) => Uint8Array.of(b)),
  ];
  for (const bytes of inputs) {
    const fail = (what, cause) => { throw new Error(`This format ${what} for ${bytes.length} ${bytes.length === 1 ? 'byte' : 'bytes'}: ${short(bytes)}`, { cause }); };
    let back;
    try { back = Uint8Array.from(await decode(JSON.parse(JSON.stringify(await encode(bytes.slice()))))); }
    catch (e) { fail(`threw "${e.message}"`, e); }
    if (back.length !== bytes.length || back.some((b, i) => b !== bytes[i])) fail(`gave back ${back.length ? short(back) : 'nothing'}`);
  }
  return inputs.length;
}
