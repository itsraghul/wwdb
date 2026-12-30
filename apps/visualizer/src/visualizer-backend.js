// The Visualizer connector: one espresso shot per record, in its pressure and flow curves.
// The protocol is in src/connector.js. What Visualizer does, with sources, is in docs/apis/visualizer.md.
// Real use waits until Visualizer's owner has been asked. See apps/visualizer/README.md.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode } from '../../../src/codecs/espresso.js';

const API = 'https://visualizer.coffee/api', SITE = 'https://visualizer.coffee/shots';
const SECOND = 1000, MINUTE = 60 * SECOND, DAY = 86_400_000;
const PAGE = 100; // the most Visualizer gives at once
const OURS = /^WWDB (?:cover [0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
// Requests Visualizer allows a free and a Premium account. Its windows start at round times, so staying
// within them over any stretch of time is enough, unless requests arrive unevenly. A 429 is still handled.
const PACE = { free: [[MINUTE, 10], [10 * MINUTE, 50]], premium: [[MINUTE, 100], [10 * MINUTE, 500]] };
// A free account stops listing a shot a month after upload, and nothing can find it then. So shots older than
// this are uploaded again when the database is opened, which leaves two weeks to do it in.
const RENEW_AGE = 14 * DAY;
const MID_RENEWAL = 30 * MINUTE; // a renewal this old was abandoned
const NO_SHOT = '00000000-0000-0000-0000-000000000000';

// recordBytes: with the 29 bytes encryption adds, a full record is a shot of 29 seconds, like a real espresso.
// shotsPerDay: free accounts get 10 new shots in any 24 hours, the user's own included. Two days either side of
// midnight can fall in the same 24 hours, so 4 a day is at most 8, which leaves the user 2. Every save uploads
// a shot, and so do the cover and each renewal. Renewals leave one a day for saving.
// dailyBytes: four full saves.
// records: every one must be uploaded again within two weeks, a few a day, so there can't be many.
// totalBytes: that many full records, encrypted.
export const LIMITS = { recordBytes: 200, dailyBytes: 800, totalBytes: 12 * 229, records: 12, shotsPerDay: 4, renewalsPerDay: 3 };

export class VisualizerBackend extends PieceConnector {
  #me = null; #public = false; #mayWrite = false; #due = 0; #leaving = false; #vet = null; #sent = []; #onWait;
  constructor(options) {
    const send = options.fetch ?? globalThis.fetch.bind(globalThis);
    // Noted here and not in call(), so that the requests the base class repeats count too.
    super({ ...options, fetch: (...request) => { this.#sent = [...this.#sent.filter(t => t > this.now() - 10 * MINUTE), this.now()]; return send(...request); } });
    this.#onWait = options.onWait ?? (() => {});
  }
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'visualizer'; }
  get title() { return 'Visualizer'; }
  get limits() { return LIMITS; }
  get url() { return SITE; }
  link(c) { return `${SITE}/${c.id}`; }
  // Without this Accept, Visualizer refuses to rename.
  authorise(token) { return { Authorization: `Bearer ${token}`, Accept: 'application/json' }; }

  async open() {
    this.#me = null; this.#mayWrite = false;
    await this.#whoAmI();
    if (!this.#leaving) await this.#renew();
  }

  // Copies of one shot, left by a renewal that stopped halfway, count as one.
  async containers() {
    const byName = new Map();
    for (const s of await this.#shots()) byName.set(s.name, [...byName.get(s.name) ?? [], s]);
    const found = [...byName].map(([name, copies]) => ({ id: copies[0].id, name, ids: copies.map(s => s.id) }));
    if (found.some(c => /^WWDB cover /.test(c.name))) this.#remember(this.#day());
    return found;
  }

  async check(bytes, containers, replacing) {
    const cover = containers.some(c => /^WWDB cover /.test(c.name)), seen = this.usage.get()?.seen;
    if (!cover && seen && this.now() - Date.parse(seen) >= RENEW_AGE) {
      throw Object.assign(new WwdbError('missing', `Visualizer no longer lists the database this browser last opened on ${seen}. Free accounts stop listing shots a month after upload. Premium would show it again. Otherwise start again, which makes a new one.`), { startOver: true });
    }
    // Every shot of a public profile appears in the community list, where other people look for real coffee.
    if (this.#public) throw new WwdbError(this.platform, 'Your Visualizer profile is public, so everyone would see these shots. Make it private in your Visualizer settings, then connect again.');
    if (!replacing && containers.filter(c => /^WWDB [0-9a-f]{24}-/.test(c.name)).length >= LIMITS.records) throw new WwdbError('limit', `The database is full. WWDB keeps up to ${LIMITS.records} records on Visualizer. Delete one first.`);
    if (this.#shotsToday() >= LIMITS.shotsPerDay) throw new WwdbError('limit', `WWDB adds at most ${LIMITS.shotsPerDay} shots a day to Visualizer, because a free account gets 10 and yours count too. Try again after midnight UTC.`);
    // Deleting a shot that can't exist shows whether the token may write, before a shot is left behind that it can't delete.
    if (!this.#mayWrite) await this.#drop(NO_SHOT);
    this.#mayWrite = true;
  }

  // A shot can't be empty, so it is made in fill(), which sets the id. Until then it is known by its name.
  async create(name) { return { id: null, name }; }
  async fill(c, bytes, done) {
    const shot = encode(bytes);
    c.id = await this.#upload(c.name, shot);
    done(shot.elapsed.length, shot.elapsed.length);
  }

  async read(c) {
    const shot = await this.call(`${API}/shots/${c.id}`);
    if (!shot.data || !shot.timeframe) {
      await this.#whoAmI(); // a dead token also gets a shot without curves, and this tells the two apart
      throw new Error('This shot has no curves');
    }
    return decode({ elapsed: shot.timeframe, pressure: shot.data.espresso_pressure, flow: shot.data.espresso_flow });
  }
  async rename(c, name) {
    await this.call(`${API}/shots/${c.id}?essentials=1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shot: { profile_title: name } }) });
    c.name = name;
  }
  async remove(c) {
    const ids = c.ids ?? (c.id ? [c.id] : []);
    let gone = !ids.length; // an upload whose reply was lost may still have worked
    for (const id of ids) if (!await this.#drop(id)) gone = true;
    // If it was gone already, another window may have just renewed it under a new id.
    if (gone) for (const s of await this.#shots()) if (s.name === c.name) await this.#drop(s.id);
  }
  drawn(bytes) { return { shot: encode(bytes) }; }

  async put(key, value, options) {
    const result = await super.put(key, value, options);
    if (this.#due && !result.warning) result.warning = `Saved, but ${this.#due} older ${this.#due === 1 ? 'shot has' : 'shots have'} not been renewed yet. Visualizer stops listing a shot a month after upload, so connect again tomorrow.`;
    return result;
  }
  async startOver(passphrase) {
    this.#remember(null);
    this.#leaving = true; // nothing is worth renewing just before it is deleted
    try { return await super.startOver(passphrase); } finally { this.#leaving = false; }
  }
  // The base class looks again before it starts over, and after the waits it knows of. Keeping pace adds others,
  // and another window may finish its own set-up during one.
  async wipe(containers) {
    const known = new Set(containers.flatMap(c => c.ids.map(id => `${id} ${c.name}`)));
    if (this.#leaving) this.#vet = async () => {
      if ((await this.#shots()).some(s => OURS.test(s.name) && !known.has(`${s.id} ${s.name}`))) throw new WwdbError('conflict', 'Another window finished setting up this database, so WWDB stopped deleting. Connect instead.');
    };
    try { await super.wipe(containers); } finally { this.#vet = null; }
  }
  async erase() { const left = await super.erase(); this.#remember(null); return left; }

  // Keeps to Visualizer's pace, instead of running into its limit: a refused request counts too.
  async call(url, options) {
    const vet = (options?.method ?? 'GET') !== 'GET' && this.#vet;
    if (await this.#pace(vet ? 2 : 1) && vet) await vet(); // room for both, so nothing waits in between
    return super.call(url, options);
  }
  // Waits until `room` more requests fit. True if it had to wait.
  async #pace(room) {
    let waited = false;
    for (const [span, most] of PACE[this.#me?.premium ? 'premium' : 'free']) {
      const recent = this.#sent.filter(t => t > this.now() - span);
      if (recent.length + room <= most) continue;
      const ms = recent.at(room - most - 1) + span - this.now();
      this.#onWait(ms);
      await this.wait(ms);
      waited = true;
    }
    return waited;
  }
  refusal(status, body) {
    if (status === 403 && !body) throw new WwdbError('auth', 'This Visualizer token is missing a permission. Make one with both "read" and "write", then connect again.');
    if (status === 403 && body.upgrade_url) return 'auth'; // "Sign in to search": a search is refused where a plain list is not
    if (status === 422 && /daily limit/i.test(body?.error)) return 'spent';
    // The daily limit on reads also answers 429, and asks to wait until midnight.
    return status === 429 && body?.retry_after > 600 ? 'spent' : super.refusal(status, body);
  }
  detail(body) { return typeof body?.error === 'string' ? body.error : super.detail(body); }

  // ---------- internals ----------
  // With a dead token, Visualizer serves some reads as if to a stranger instead of refusing. This call is sure to refuse.
  async #whoAmI() {
    const me = await this.call(`${API}/me`);
    if (!me?.id || (this.#me && me.id !== this.#me.id)) throw new WwdbError('auth', 'This Visualizer token belongs to another account. Connect again.');
    this.#me = me; this.#public = me.public !== false;
  }

  // Every shot of this user with WWDB in its name, newest first.
  async #shots() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const shots = new Map();
      let count, whole = true;
      for (let page = 1, pages = 1; page <= pages; page++) {
        const r = await this.call(`${API}/shots?${new URLSearchParams({ full: 1, items: PAGE, page, profile_title: 'WWDB' })}`);
        if (r.user_id !== this.#me?.id) { await this.#whoAmI(); throw new WwdbError('auth', 'Visualizer did not accept this token. Connect again.'); }
        if (!Array.isArray(r.data) || !Number.isInteger(r.paging?.count)) throw new WwdbError(this.platform, 'Visualizer sent an unreadable list.');
        if (page > 1 && r.paging.count !== count) whole = false;
        ({ count, pages } = r.paging);
        for (const s of r.data) shots.set(s.id, { id: s.id, name: s.profile_title ?? '', at: Date.parse(s.start_time), changed: s.updated_at * SECOND, open: 'user_name' in s });
      }
      // Pages are cut by position, so a change between two of them can hide a shot or show it twice.
      if (!whole || shots.size !== count) continue;
      const all = [...shots.values()];
      if (all.length) this.#public = all.some(s => s.open);
      return all.sort((a, b) => uploaded(b) - uploaded(a) || (a.id < b.id ? -1 : 1));
    }
    throw new WwdbError(this.platform, 'Your Visualizer shots keep changing while WWDB reads the list. Try again in a moment.');
  }

  // The random temperature is decoration and never read. Without it, two uploads of the same bytes would be one shot.
  async #upload(name, shot) {
    this.#count(); // counted first, because a dropped request may still have worked
    const temperature_mix = shot.elapsed.map(() => (9250 + crypto.getRandomValues(new Uint8Array(1))[0] % 100) / 100);
    const { id } = await this.call(`${API}/shots/upload`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timestamp: Math.floor(this.now() / SECOND), profile_title: name, ...shot, temperature_mix }),
    });
    if (!id) throw new WwdbError(this.platform, 'Visualizer did not say where it put the shot.');
    return id;
  }
  // False if the shot was gone already.
  async #drop(id) { return Boolean(await this.call(`${API}/shots/${id}`, { method: 'DELETE', missingIsFine: true })); }

  // Uploads aging shots again under the same name, so that a free account keeps listing them. Failing here must
  // not stop the database from opening, because everything is still there.
  async #renew() {
    this.#due = 0;
    if (this.#me.premium || this.#public) return;
    const byName = new Map();
    for (const s of await this.#shots()) if (OURS.test(s.name)) byName.set(s.name, [...byName.get(s.name) ?? [], s]);
    const age = s => this.now() - uploaded(s), all = [...byName.values()];
    // The cover first, because nothing opens without it. Then the oldest.
    const due = all.filter(([s]) => age(s) > RENEW_AGE).sort(([a], [b]) => / cover /.test(b.name) - / cover /.test(a.name) || age(b) - age(a));
    this.#due = due.length;
    try {
      for (const [newest, ...copies] of all) if (copies.length && age(newest) > MID_RENEWAL && await this.#whole(newest)) for (const c of copies) await this.#drop(c.id);
      for (const [s] of due) {
        if (this.#shotsToday() >= LIMITS.renewalsPerDay) return;
        const bytes = await this.#whole(s);
        if (!bytes) { this.#due--; continue; } // damaged, and a copy would be too
        const started = this.now(), shot = encode(bytes), copy = { id: await this.#upload(s.name, shot) }, back = await this.#whole(copy);
        if (!back || String(back) !== String(bytes)) { await this.#drop(copy.id); return; }
        // Whoever deletes the original decides. If it was gone, the record was deleted, replaced or renewed elsewhere.
        if (!await this.#drop(s.id) && this.now() - started < MID_RENEWAL) await this.#drop(copy.id);
        this.#due--;
      }
    } catch (e) { if (!(e instanceof WwdbError) || e.code === 'auth') throw e; }
  }
  async #whole(s) { try { return await this.read(s); } catch (e) { if (e instanceof WwdbError && e.code !== 'missing') throw e; return null; } }

  // Kept under their own names, beside the base class's { day, bytes }.
  #day() { return new Date(this.now()).toISOString().slice(0, 10); }
  #shotsToday() { const made = this.usage.get()?.made; return made?.day === this.#day() ? made.shots : 0; }
  #count() { this.usage.set({ ...this.usage.get(), made: { day: this.#day(), shots: this.#shotsToday() + 1 } }); }
  #remember(seen) { if ((this.usage.get()?.seen ?? null) !== seen) this.usage.set({ ...this.usage.get(), seen }); }
}

// When a shot was uploaded. Visualizer never says, but WWDB sets the start time to that moment. The user can hide
// start times. Then only the last change is known, which is later if the user edited the shot.
function uploaded(s) {
  return Math.min(...[s.at, s.changed].filter(Number.isFinite));
}
