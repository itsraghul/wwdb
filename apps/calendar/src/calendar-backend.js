// The Google Calendar connector: one secondary calendar per record, one five-minute meeting a day.
// A meeting's start time in UTC is its byte times five minutes. The protocol is in src/connector.js.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode } from '../../../src/codecs/calendar.js';

const API = 'https://www.googleapis.com/calendar/v3';
// The day of the first meeting. Changing it breaks every record already saved.
const FIRST_DAY = '2027-01-01';
const MEETING = 5 * 60_000;
// Decoration only, chosen by position. A title must never depend on the data.
const TITLES = ['Quick sync', 'Alignment check-in', 'Pre-meeting', 'Stakeholder touchpoint', 'Follow-up to the follow-up', 'Synergy review', 'Calendar review'];
// Google allows 600 requests a minute, and warns against writing to one calendar in quick
// succession without giving a number. This pause keeps to half the known limit.
const PAUSE = 200;
// Marks a meeting as WWDB's: a fixed word, a random part and the position, never data. Unlike an extended
// property, an id can't be carried over when someone duplicates a meeting. Google allows only 0-9 and a-v.
const OUR_ID = /^piece[0-9a-f]{8}\d{5}$/;

// recordBytes: every byte is a request, and encryption adds 29. A full record is 157 meetings, about a minute.
// Google restricts accounts that create "more than 60 calendars in a short period" or "more than
// 100,000 events", without defining the period. Every save creates a calendar, so the daily
// numbers are half of those: two days either side of midnight still stay within them.
// calendars: Google recommends owning at most 100. Calendars the user made count too.
export const LIMITS = { recordBytes: 128, dailyBytes: 4096, totalBytes: 16 * 1024, calendars: 100, calendarsPerDay: 30, eventsPerDay: 50_000 };

export class CalendarBackend extends PieceConnector {
  #me = null; #owned = 0;
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'calendar'; }
  get title() { return 'Google Calendar'; }
  get limits() { return LIMITS; }
  get url() { return `https://calendar.google.com/calendar/r/month/${FIRST_DAY.split('-').map(Number).join('/')}`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }
  async open() { this.#me = null; }

  // Only calendars this user owns. "owner" access is not enough: Google also gives it to people a
  // calendar is shared with, so the data owner must match too.
  async containers() {
    // A calendar the user has hidden must still be found, or its records would look deleted.
    const all = await this.#pages('/users/me/calendarList', { minAccessRole: 'owner', showHidden: true });
    const me = this.#me ?? all.find(c => c.primary)?.id;
    const others = all.filter(c => !c.primary && !c.deleted && c.accessRole === 'owner');
    const unclear = others.some(c => /^WWDB /.test(c.summary) && !(c.dataOwner && me));
    if (unclear) throw new WwdbError(this.platform, 'Google Calendar did not say who owns a WWDB calendar, so nothing was touched.');
    const mine = others.filter(c => c.dataOwner?.toLowerCase() === me?.toLowerCase());
    this.#owned = mine.length;
    return mine.map(c => ({ id: c.id, name: c.summary ?? '' }));
  }

  async check(bytes, containers, replacing) {
    const { calendars, events } = this.#today();
    // The last place is kept for replacing a record, which needs one more calendar for a moment.
    if (this.#owned + (replacing ? 1 : 2) > LIMITS.calendars) throw new WwdbError('limit', `Google recommends owning at most ${LIMITS.calendars} calendars, and a save needs one more. Delete a record or another calendar first.`);
    if (calendars + 1 > LIMITS.calendarsPerDay) throw new WwdbError('limit', `Each save creates a calendar, and WWDB stops at ${LIMITS.calendarsPerDay} a day so Google doesn't restrict your account. Try again after midnight UTC.`);
    if (events + bytes > LIMITS.eventsPerDay) throw new WwdbError('limit', `WWDB stops at ${LIMITS.eventsPerDay} meetings a day so Google doesn't restrict your account. Try again after midnight UTC.`);
  }

  async create(name) {
    this.#count({ calendars: 1 }); // counted first, because a dropped request may still have worked
    const made = await this.#send('POST', '/calendars', { summary: name, timeZone: 'UTC' });
    // The primary calendar's id is only "usually" the user's address. This reply is certain.
    this.#me = made.dataOwner ?? this.#me;
    return { id: made.id, name };
  }

  async fill(c, bytes, done) {
    this.#count({ events: bytes.length });
    const batch = [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
    for (const [i, start] of encode(bytes, FIRST_DAY).entries()) {
      if (i) await this.wait(PAUSE);
      await this.#send('POST', `${path(c)}/events`, {
        id: `piece${batch}${String(i).padStart(5, '0')}`,
        summary: TITLES[i % TITLES.length],
        start: { dateTime: start, timeZone: 'UTC' },
        end: { dateTime: new Date(Date.parse(start) + MEETING).toISOString(), timeZone: 'UTC' },
        transparency: 'transparent', // shown as free
        reminders: { useDefault: false },
      });
      done(i + 1, bytes.length);
    }
  }

  // singleEvents is false so a repeating meeting arrives as one, and is refused, instead of as many ordinary ones.
  async read(c) {
    return decode((await this.#pages(`${path(c)}/events`, { singleEvents: false, timeZone: 'UTC' })).map(startOf), FIRST_DAY);
  }
  rename(c, name) { return this.#send('PATCH', path(c), { summary: name }); }
  // Deleting a calendar deletes every meeting in it for good, so first make sure the user put none of their own there.
  async remove(c) {
    if (await this.#onlyOurs(c)) await this.call(API + path(c), { method: 'DELETE', as: 'nothing', missingIsFine: true });
  }
  // Looks at every calendar before deleting the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const c of containers) await this.#onlyOurs(c);
    await super.wipe(containers);
  }
  drawn(bytes) { return { starts: encode(bytes, FIRST_DAY) }; }

  refusal(status, body) {
    if (status === 410) return 'missing';
    if (status !== 403) return super.refusal(status, body);
    const why = [...body?.error?.errors ?? [], ...body?.error?.details ?? []].map(e => e.reason);
    const is = (...reasons) => reasons.some(r => why.includes(r));
    if (is('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) throw new WwdbError('auth', 'WWDB is missing a Google Calendar permission. Connect again and leave every box ticked.');
    if (is('quotaExceeded', 'dailyLimitExceeded')) return 'spent';
    return is('rateLimitExceeded', 'userRateLimitExceeded') ? 'slow' : null;
  }

  // ---------- internals ----------
  #send(method, where, body) {
    return this.call(API + where, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  // True if WWDB made every meeting in the calendar, moved or retitled ones included. False if the calendar is already gone.
  async #onlyOurs(c) {
    const events = await this.#pages(`${path(c)}/events`, { singleEvents: false, fields: 'nextPageToken,items(id,summary)' }, { missingIsFine: true });
    const other = events?.find(e => !OUR_ID.test(e.id));
    if (other) throw new WwdbError(this.platform, `The calendar "${c.name}" also holds a meeting WWDB did not make${other.summary ? `, "${other.summary}"` : ''}, so WWDB did not delete it. Move that meeting to another calendar in Google Calendar and try again.`);
    return Boolean(events);
  }
  // A page can be short or even empty while more follow. Only a missing token means the end.
  async #pages(where, query, options) {
    const items = [];
    for (let pageToken; ;) {
      const page = await this.call(`${API}${where}?${new URLSearchParams({ maxResults: 250, ...query, ...(pageToken && { pageToken }) })}`, options);
      if (!page) return undefined; // gone, where the caller allows that
      items.push(...page.items ?? []);
      if (!(pageToken = page.nextPageToken)) return items;
    }
  }

  // Kept under its own name and day, beside the base class's { day, bytes }.
  #today() {
    const day = new Date(this.now()).toISOString().slice(0, 10), made = this.usage.get()?.made;
    return made?.day === day ? made : { day, calendars: 0, events: 0 };
  }
  #count({ calendars = 0, events = 0 }) {
    const t = this.#today();
    this.usage.set({ ...this.usage.get(), made: { day: t.day, calendars: t.calendars + calendars, events: t.events + events } });
  }
}

const path = c => `/calendars/${encodeURIComponent(c.id)}`;

// The start of an ordinary meeting. A time without an offset is refused, because it would be read in this computer's time zone.
function startOf(e) {
  const odd = e.status === 'cancelled' || e.recurrence || e.recurringEventId || (e.eventType ?? 'default') !== 'default';
  if (odd || !/T.*(Z|[+-]\d\d:\d\d)$/.test(e.start?.dateTime ?? '')) throw new Error('This calendar holds a meeting WWDB did not make');
  return e.start.dateTime;
}
