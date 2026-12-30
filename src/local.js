// A database in any format, kept wherever you like: memory, a file or localStorage. No account needed.
// It uses the same encryption, checks and save order as the real platforms. See PieceConnector.
//
//   format   { encode(bytes), decode(disguise), maxBytes? }. The disguise must survive being saved as JSON
//   store    { get(), set(list) }, both immediate. Holds [{ id, name, data }], where `data` is your disguise
//   title    what error messages call it
import { PieceConnector } from './connector.js';
import { WwdbError } from './errors.js';
import { inMemory } from './usage.js';

const RECORD = 4096, SEAL = 29; // what encryption adds
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');

export class LocalBackend extends PieceConnector {
  platform = 'local';
  url = '';
  #store;
  constructor({ format, store = inMemory([]), title = 'your store', ...options }) {
    super({ getToken: () => null, wait: async () => {}, ...options }); // nothing here is ever slow to show up
    if (typeof format?.encode !== 'function' || typeof format?.decode !== 'function') throw new WwdbError('input', 'A format needs encode() and decode().');
    this.format = format; this.title = title; this.#store = store;
  }
  // A getter, because the parent's constructor already needs it.
  get limits() { return { recordBytes: Math.min(RECORD, (this.format?.maxBytes ?? Infinity) - SEAL), dailyBytes: Infinity, totalBytes: 64 * 1024 }; }

  #all() { return this.#store.get() ?? []; }
  #find(c) {
    const box = this.#all().find(b => b.id === c.id);
    if (!box) throw new WwdbError('missing', `${this.title} no longer has this.`);
    return box;
  }
  #change(c, change) { this.#find(c); this.#store.set(this.#all().map(b => (b.id === c.id ? { ...b, ...change } : b))); }

  async containers() { return this.#all().map(({ id, name }) => ({ id, name })); }
  async create(name) {
    const box = { id: newId(), name };
    this.#store.set([...this.#all(), { ...box, data: null }]);
    return box;
  }
  async fill(c, bytes, done) {
    const data = await this.format.encode(bytes);
    this.#change(c, { data: JSON.parse(JSON.stringify(data)) }); // so a format that JSON would spoil fails here, not later
    done(1, 1);
  }
  async read(c) { return Uint8Array.from(await this.format.decode(this.#find(c).data)); }
  async rename(c, name) { this.#change(c, { name }); }
  async remove(c) { this.#store.set(this.#all().filter(b => b.id !== c.id)); }
  drawn(bytes) { return { disguise: this.format.encode(bytes) }; }
}
