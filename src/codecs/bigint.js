export const toBig = bytes => BigInt('0x' + (Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') || '0'));
export const fromBig = (n, length) => {
  const hex = n.toString(16).padStart(length * 2, '0');
  if (hex.length > length * 2) throw new Error('Number is too large');
  return Uint8Array.from({ length }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
};
