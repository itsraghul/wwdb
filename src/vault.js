// Encryption. Keys come from the passphrase and never leave the browser.
const text = new TextEncoder();
const VERSION = 1;
export const SALT_BYTES = 16;

export async function openVault(passphrase, salt) {
  const { subtle } = globalThis.crypto;
  const base = await subtle.importKey('raw', text.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const master = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, base, 256);
  const hkdf = await subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  const derive = (info, algorithm, uses) =>
    subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: text.encode(info) }, hkdf, algorithm, false, uses);
  const aes = await derive('wwdb encrypt', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);
  const mac = await derive('wwdb names', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);

  return {
    // `context` is authenticated, so one picture can't be passed off as another.
    async seal(bytes, context) {
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: text.encode(context) }, aes, bytes));
      const out = new Uint8Array(13 + body.length);
      out[0] = VERSION;
      out.set(nonce, 1);
      out.set(body, 13);
      return out;
    },
    async open(sealed, context) {
      if (sealed[0] !== VERSION) throw new Error('Unknown format version');
      return new Uint8Array(await subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.slice(1, 13), additionalData: text.encode(context) }, aes, sealed.slice(13)));
    },
    // Tab names reveal nothing about the record key.
    async tabName(key) {
      const h = new Uint8Array(await subtle.sign('HMAC', mac, text.encode(key)));
      return 'art-' + [...h.slice(0, 12)].map(b => b.toString(16).padStart(2, '0')).join('');
    },
  };
}
