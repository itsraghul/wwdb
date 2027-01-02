// The Habitica connector: one tag per record, and custom rewards with absurd prices that carry it.
// The data is the prices. The protocol is in src/connector.js.
// Written from Habitica's own source code as of 2027-01-02. See docs/apis/habitica.md.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, isOurs } from '../../../src/codecs/gold.js';

const API = 'https://habitica.com/api/v3';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, CLIENT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-[\w.]{1,40}$/i;
// Habitica allows 30 requests a minute for each user, and the last few are left for the user's other tools.
const KEEP = 5, MINUTE = 60_000;
const GAP = 2400; // milliseconds between requests, used only if Habitica doesn't say how many are left
const UNFINISHED = /^WWDB writing /; // the name src/connector.js gives a save in progress
const ROUNDS = 3; // looks for rewards that turn up while a record is being deleted

// recordBytes: six bytes a reward, and encryption adds 29, so a full record is 27 rewards. Saving them takes one
// request, but deleting takes one each, or about a minute at the pace above.
// dailyBytes: every byte saved has to be deleted again one day, a reward at a time.
// totalBytes: keeps the user's rewards column to about 200 extra rewards, and a full erase to 7 to 11 minutes.
export const LIMITS = { recordBytes: 128, dailyBytes: 1024, totalBytes: 1024 };

export class HabiticaBackend extends PieceConnector {
  #client; #tell; #ready = -Infinity; // #ready: when the next request may go out

  // client: "<Habitica user ID of whoever runs this copy of WWDB>-WWDB". Habitica uses it to reach the maker of a tool
  // that causes trouble, so it must be a real one, and not the ID of the person logging in.
  constructor({ client, getToken, fetch: f = globalThis.fetch.bind(globalThis), onWait = () => {}, ...more }) {
    if (!CLIENT.test(client ?? '')) throw new WwdbError('input', 'Habitica needs to know who made this tool. Set `client` to the maker\'s Habitica user ID followed by "-WWDB".');
    super({
      ...more, onWait,
      // Checked here, because a half-pasted token would otherwise look like a broken connection.
      getToken: () => {
        const token = getToken();
        if (token && !(UUID.test(token.user) && UUID.test(token.key))) throw new WwdbError('auth', 'That is not a Habitica user ID and API token. Both look like 12345678-90ab-416b-cdef-1234567890ab.');
        return token;
      },
      fetch: (url, options) => this.#paced(f, url, options),
    });
    this.#client = client; this.#tell = onWait;
  }
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'habitica'; }
  get title() { return 'Habitica'; }
  get limits() { return LIMITS; }
  get url() { return 'https://habitica.com'; }
  // In headers, so that neither ever shows up in an address. The token opens the whole account.
  authorise({ user, key }) { return { 'x-api-user': user, 'x-api-key': key, 'x-client': this.#client }; }

  // ---------- containers ----------
  async containers() {
    // A tag that came with a challenge or a group is named by somebody else.
    return list(await this.call(`${API}/tags`)).filter(t => !t.challenge && !t.group).map(({ id, name }) => ({ id, name }));
  }
  async create(name) {
    const { data } = await this.#send('/tags', { name });
    if (!UUID.test(data?.id)) throw new WwdbError(this.platform, 'Habitica did not say which tag it made.');
    return { id: data.id, name };
  }
  async fill(c, bytes, done) {
    const rewards = encode(bytes);
    // Habitica puts each new reward above the last, so they go in backwards to read from the top.
    const { data } = await this.#send('/tasks/user', rewards.map(({ text, price }) => ({ type: 'reward', text, value: price, tags: [c.id] })).reverse());
    c.made = new Set([data].flat().map(t => t?.id)); // finds them again even if another window deletes the tag
    done(rewards.length, rewards.length);
  }
  async read(c) {
    const rewards = (await this.#tasks('type=rewards')).filter(t => t.tags?.includes(c.id));
    try { return decode(rewards.map(({ text, value }) => ({ text, price: value }))); }
    catch (e) {
      // Perhaps another window is deleting it at this moment, which starts by renaming the tag.
      const tag = (await this.containers()).find(t => t.id === c.id);
      throw tag?.name === c.name ? e : new WwdbError('missing', 'Habitica no longer has this. Another window deleted or replaced it.');
    }
  }
  async rename(c, name) {
    await this.#send(`/tags/${c.id}`, { name }, 'PUT');
    c.name = name; // so that remove() knows the save counted
  }

  // Habitica deletes one reward at a time, and deleting a tag leaves its rewards behind. So the tag is first renamed to
  // an unfinished save from long ago. That one request removes the record, and if the rest is cut off, the next save
  // finds the leftover by its name and finishes the job.
  async remove(c) {
    const unfinished = UNFINISHED.test(c.name);
    let tasks = await this.#tasks('history=false'), left = this.#onlyOurs(c, tasks);
    if (!unfinished) await this.call(`${API}/tags/${c.id}`, { ...json({ name: `WWDB writing ${c.id.slice(0, 8).toLowerCase()} 0` }, 'PUT'), missingIsFine: true });
    // Looks again until nothing is left.
    for (let round = 0; round === 0 || left.length; round++) {
      if (round === ROUNDS) throw new WwdbError(this.platform, 'Habitica still shows rewards that were deleted. The next save tries again.');
      await this.#delete(left);
      tasks = await this.#tasks('history=false'); left = this.#onlyOurs(c, tasks);
    }
    await this.call(`${API}/tags/${c.id}`, { method: 'DELETE', missingIsFine: true });
    if (!unfinished || c.made) return;
    // Another window may still have been filling this one. Rewards that arrived just before the tag went have lost it, and
    // are only known by being new.
    const known = new Set(tasks.map(t => t.id));
    await this.#delete((await this.#tasks('type=rewards')).filter(t => !known.has(t.id) && !t.tags?.length && isPlain(t)));
  }
  // Looks at every tag before emptying the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    const tasks = await this.#tasks('history=false');
    for (const c of containers) this.#onlyOurs(c, tasks);
    await super.wipe(containers);
    await this.#sweepLoose();
  }
  // Runs before every save. Like any other leftover, a loose reward does no harm, so trouble here doesn't stop the save.
  async check(bytes, containers) { await this.#sweepLoose(containers).catch(e => { if (e.code === 'auth') throw e; }); }
  drawn(bytes) { return { rewards: encode(bytes) }; }

  // Habitica also answers 401 for things a login may not do, such as deleting a challenge's task.
  refusal(status, body) {
    if (status === 401) return body?.error === 'invalid_credentials' ? 'auth' : null;
    return super.refusal(status, body);
  }

  // ---------- internals ----------
  #send(path, body, method = 'POST') { return this.call(API + path, json(body, method)); }
  async #tasks(query) { return list(await this.call(`${API}/tasks/user?${query}`)); }
  async #delete(rewards) { for (const t of rewards) await this.call(`${API}/tasks/${t.id}`, { method: 'DELETE', missingIsFine: true }); }
  // Habitica accepts rewards for a tag that is already gone, so a window that was closed while another one started over can
  // leave some behind. They still carry the ID of that tag, which nothing else in Habitica does.
  // The tags are read after the rewards: every tag that a saved reward carries existed before it.
  async #sweepLoose(known = []) {
    const seen = new Set(known.map(c => c.id)), rewards = (await this.#tasks('type=rewards')).filter(t => t.tags?.length && isPlain(t) && !t.tags.some(id => seen.has(id)));
    if (!rewards.length) return;
    const tags = new Set(list(await this.call(`${API}/tags`)).map(t => t.id));
    await this.#delete(rewards.filter(t => !t.tags.some(id => tags.has(id))));
  }
  // The rewards WWDB put under this tag. Stops if the user gave the tag to something else, or wrote a note on a reward.
  #onlyOurs(c, tasks) {
    const tagged = tasks.filter(t => t.tags?.includes(c.id) || c.made?.has(t.id)), other = tagged.find(t => !isPlain(t));
    if (other) throw new WwdbError(this.platform, `"${other.text}" has the tag "${c.name}" but isn't as WWDB made it, so WWDB did not delete that tag or its rewards. Take the tag off it in Habitica, or delete it yourself, and try again.`);
    return tagged;
  }

  // Sends one request, after waiting for a new minute if this one is nearly used up.
  async #paced(f, url, options) {
    const early = Math.min(MINUTE, this.#ready - this.now()); // the computer's clock may have been set back
    if (early > 0) { if (early > GAP) this.#tell(early); await this.wait(early); }
    const r = await f(url, options), left = r.headers.get('X-RateLimit-Remaining'), ends = Date.parse(r.headers.get('X-RateLimit-Reset')) - this.now();
    // The end of the minute is on Habitica's clock. If that makes no sense on this one, wait a whole minute.
    this.#ready = this.now() + (left === null ? GAP : Number(left) > KEEP ? 0 : ends > 0 && ends < MINUTE ? ends + 1000 : MINUTE);
    // Habitica's database took too long, so nobody knows if the change was made. Treated like a dropped connection.
    if (r.status === 408) throw new TypeError('The request timed out');
    return r;
  }
}

const json = (body, method) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// A reward as WWDB makes them, with nothing added by the user.
const isPlain = t => t.type === 'reward' && isOurs(t.text) && !t.notes && !t.challenge?.id && !t.group?.id;
// An answer without a list must never look like an empty one: WWDB would set up a new database.
function list(answer) {
  if (!Array.isArray(answer?.data)) throw new WwdbError('habitica', 'Habitica sent a reply WWDB does not understand.');
  return answer.data;
}
