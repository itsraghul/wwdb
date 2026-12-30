// A database in any format, on any store: memory, a folder, localStorage or one you write.
// It uses the same encryption, checks and save order as the real platforms. See PieceConnector.
//
//   format   { encode(bytes), decode(disguise), maxBytes? }. The disguise must survive being saved as JSON
//   store    { list(), read(id), write(id, box), remove(id) }, see CONTRIBUTING.md. src/stores/ has some
//   cache    { get(name), set(name, text), delete(name) }, optional. A Map will do. src/caches/ has more
//   title    what error messages call the store
import { PieceConnector } from './connector.js';
import { WwdbError } from './errors.js';
import { memoryStore } from './stores/memory.js';

const RECORD = 4096, SEAL = 29; // what encryption adds
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');

export class LocalBackend extends PieceConnector {
  platform = 'local';
  url = '';
  #store;
  constructor({ format, store = memoryStore(), title = 'your store', ...options }) {
    super({ getToken: () => null, wait: async () => {}, ...options }); // a store shows every change at once, so nothing needs a pause
    if (typeof format?.encode !== 'function' || typeof format?.decode !== 'function') throw new WwdbError('input', 'A format needs encode() and decode().');
    const missing = ['list', 'read', 'write', 'remove'].filter(f => typeof store?.[f] !== 'function');
    if (missing.length) throw new WwdbError('input', `This store has no ${missing.join('(), ')}().`);
    this.format = format; this.title = title; this.#store = store;
  }
  // A getter, because the parent's constructor already needs it.
  get limits() { return { recordBytes: Math.min(RECORD, (this.format?.maxBytes ?? Infinity) - SEAL), dailyBytes: Infinity, totalBytes: 64 * 1024 }; }

  // A store that is out of reach must never look like a damaged record, or someone might delete a good one.
  async #ask(does, ...args) {
    try { return await this.#store[does](...args); }
    catch (e) {
      if (e instanceof WwdbError) throw e;
      const unsure = does === 'write' || does === 'remove'; // it may have happened before it failed
      throw Object.assign(new WwdbError('store', `There was a problem with ${this.title}. ${e?.message ?? e}`, { cause: e }), { unsure });
    }
  }
  async #box(c) {
    const box = await this.#ask('read', c.id);
    if (!box) throw new WwdbError('missing', `This is no longer in ${this.title}.`);
    if (typeof box.name !== 'string') throw this.#nameless(c.id);
    return box;
  }

  // A damaged box could be anyone's record. Leaving it out would look as if that record had never been saved.
  #nameless(id) { return new WwdbError('store', `A box in ${this.title} has lost its name, so it is damaged: ${id ?? 'no id'}.`); }

  async containers() {
    return (await this.#ask('list')).map(box => {
      if (typeof box?.id !== 'string' || typeof box.name !== 'string') throw this.#nameless(box?.id);
      return { id: box.id, name: box.name };
    });
  }
  async create(name) {
    const id = newId();
    await this.#ask('write', id, { name, data: null });
    return { id, name };
  }
  async fill(c, bytes, done) {
    const data = JSON.parse(JSON.stringify(await this.format.encode(bytes))); // a format that JSON would spoil fails here, not later
    await this.#ask('write', c.id, { name: c.name, data });
    done(1, 1);
  }
  async read(c) { return Uint8Array.from(await this.format.decode((await this.#box(c)).data)); }
  async rename(c, name) { await this.#ask('write', c.id, { ...await this.#box(c), name }); }
  async remove(c) { await this.#ask('remove', c.id); }
  drawn(bytes) { return { disguise: this.format.encode(bytes) }; }
}
