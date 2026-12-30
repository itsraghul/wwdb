// A stand-in for the parts of the Google Calendar API v3 that WWDB uses, written from Google's
// documentation. Facts, links and open points are in docs/apis/calendar.md. Where the documentation
// leaves a choice, this picks the one hardest on a connector and says ASSUMED.
import { createSim, rateLimit, realClock, reply } from './kit.js';

const DAY = 86_400_000, HOUR = 3_600_000;
const SCOPE = 'https://www.googleapis.com/auth/calendar';
const EVENT_WRITE = ['', '.app.created', '.events', '.events.owned'];
const EVENT_READ = [...EVENT_WRITE, '.events.freebusy', '.events.owned.readonly', '.events.public.readonly', '.events.readonly', '.readonly'];
const CALENDAR_WRITE = ['', '.app.created', '.calendars'];
const LIST_READ = ['', '.calendarlist', '.calendarlist.readonly', '.readonly'];   // not .app.created

class Refused extends Error {
  constructor(code, reason, message, domain = 'global') { super(message); Object.assign(this, { code, reason, domain }); }
  reply() { return reply(this.code, { error: { errors: [{ domain: this.domain, reason: this.reason, message: this.message }], code: this.code, message: this.message } }); }
}
const invalid = message => new Refused(400, 'invalid', message);
const required = message => new Refused(400, 'required', message);
const notFound = () => new Refused(404, 'notFound', 'Not Found');
// The three documented ways to say "too fast". Google does not say which one comes when.
const TOO_FAST = [
  () => new Refused(403, 'rateLimitExceeded', 'Rate Limit Exceeded', 'usageLimits'),
  () => new Refused(403, 'userRateLimitExceeded', 'User Rate Limit Exceeded', 'usageLimits'),
  () => new Refused(429, 'rateLimitExceeded', 'Rate Limit Exceeded', 'usageLimits'),
];
const usedUp = () => new Refused(403, 'quotaExceeded', 'Calendar usage limits exceeded.', 'usageLimits');
const REFUSALS = {
  401: () => new Refused(401, 'authError', 'Invalid Credentials'),
  403: TOO_FAST[1], 404: notFound, 429: TOO_FAST[2],
  500: () => new Refused(500, 'backendError', 'Backend Error'),
};

// Text that looks random but is the same every time, for ids and for scrambling the order.
function scramble(text, length = 26) {
  let out = '', h = 2166136261;
  for (let round = 0; out.length < length; round++) {
    for (const c of `${round}:${text}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    out += '0123456789abcdefghijklmnopqrstuv'[(h >>> 11) & 31];
  }
  return out;
}

// --- Time -------------------------------------------------------------------------------------

const zones = new Map();
function clockIn(zone) {
  if (!zones.has(zone)) zones.set(zone, new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }));
  return zones.get(zone);
}
function checkZone(zone) {
  try { clockIn(zone); } catch { throw invalid(`Invalid time zone definition: ${zone}`); }
  return zone;
}
function offsetMinutes(t, zone) {
  const part = Object.fromEntries(clockIn(zone).formatToParts(t).map(p => [p.type, p.value]));
  return Math.round((Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - Math.floor(t / 1000) * 1000) / 60_000);
}
const two = n => String(n).padStart(2, '0');
// 2030-01-01T21:15:00Z becomes 2030-01-01T16:15:00-05:00 when the answer is in New York time.
function show(t, zone) {
  const offset = offsetMinutes(t, zone), size = Math.abs(offset);
  return new Date(t + offset * 60_000).toISOString().slice(0, 19) + (offset ? `${offset < 0 ? '-' : '+'}${two(Math.floor(size / 60))}:${two(size % 60)}` : 'Z');
}
function instant(text, name, zone) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:?\d\d)?$/i.exec(text);
  const local = m ? Date.parse(m[1] + 'Z') : NaN;
  if (Number.isNaN(local)) throw invalid(`Invalid value for ${name}: ${text}`);
  if (m[2]) return Date.parse(m[1] + m[2].toUpperCase().replace(/(\d\d)(\d\d)$/, '$1:$2'));
  if (!zone) throw required(`Missing time zone definition for ${name}.`);
  const guess = local - offsetMinutes(local, zone) * 60_000;
  return local - offsetMinutes(guess, zone) * 60_000;
}
// { at, timeZone? } for a timed event, { at, date } for an all-day one.
function readTime(value, name) {
  if (!value || typeof value !== 'object') throw required(`Missing ${name} time.`);
  only(value, ['date', 'dateTime', 'timeZone'], name);
  if (!value.date === !value.dateTime) throw required(`Give ${name}.dateTime or ${name}.date.`);
  const timeZone = value.timeZone && checkZone(value.timeZone);
  if (value.date) {
    const at = /^\d{4}-\d\d-\d\d$/.test(value.date) ? Date.parse(value.date) : NaN;
    if (Number.isNaN(at)) throw invalid(`Invalid value for ${name}.date: ${value.date}`);
    return { at, date: value.date };
  }
  return { at: instant(value.dateTime, `${name}.dateTime`, timeZone), ...(timeZone && { timeZone }) };
}
const showTime = (time, zone) => time.date ? { date: time.date }
  : { dateTime: show(time.at, zone), ...(time.timeZone && { timeZone: time.timeZone }) };

// --- Checking requests --------------------------------------------------------------------------

// Google's treatment of unknown names is not documented. ASSUMED refused, so mistakes show up.
function only(object, names, where) {
  for (const key of Object.keys(object)) if (!names.includes(key)) throw invalid(`The simulator does not know "${key}" in ${where}`);
}
function choice(value, name, options) {
  if (value !== undefined && value !== null && !options.includes(value)) throw invalid(`Invalid value for ${name}: ${value}`);
  return value;
}
const flag = (query, name) => choice(query.get(name), name, ['true', 'false']) === 'true';
function whole(query, name, fallback, min, max) {
  const text = query.get(name);
  if (text === null) return fallback;
  if (!/^\d+$/.test(text) || Number(text) < min) throw invalid(`Invalid value for ${name}: ${text}`);
  return Math.min(Number(text), max);       // "can never be larger than": ASSUMED cut to the maximum, not refused
}
function readBody(request, names) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) throw invalid('Send the body as application/json');
  let body;
  try { body = request.json(); } catch { throw new Refused(400, 'parseError', 'Parse Error'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('The body must be a JSON object');
  only(body, names, 'the body');
  for (const key of ['summary', 'description', 'location']) if (body[key] !== undefined && typeof body[key] !== 'string') throw invalid(`Invalid value for ${key}`);
  return body;
}

// fields=nextPageToken,items(id,start/dateTime) keeps only those parts of the answer.
function pick(data, mask) {
  let i = 0;
  const wrong = () => invalid(`Invalid field selection ${mask}`);
  const merge = (a, b) => a && b && Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])]
    .map(k => [k, k in a && k in b ? merge(a[k], b[k]) : k in a ? a[k] : b[k]]));
  const one = () => {
    const name = /^(\*|\w+)/.exec(mask.slice(i))?.[0];
    if (!name) throw wrong();
    i += name.length;
    if (mask[i] === '/') { i++; return { [name]: one() }; }
    if (mask[i] !== '(') return { [name]: null };
    i++;
    const inner = list();
    if (mask[i++] !== ')') throw wrong();
    return { [name]: inner };
  };
  const list = () => {
    let tree = one();
    while (mask[i] === ',') { i++; tree = merge(tree, one()); }
    return tree;
  };
  const tree = list();
  if (i !== mask.length) throw wrong();
  const keep = (value, part) => !part || value === null || typeof value !== 'object' ? value
    : Array.isArray(value) ? value.map(v => keep(v, part))
    : Object.fromEntries(Object.entries(value).filter(([k]) => k in part || '*' in part).map(([k, v]) => [k, keep(v, k in part ? part[k] : part['*'])]));
  return keep(data, tree);
}

// --- What Google stores -------------------------------------------------------------------------

function firstState(now) {
  const day = Math.floor(now / DAY) * DAY;
  const own = (id, summary, at, minutes) => ({ id, summary, start: { at }, end: { at: at + minutes * 60_000 }, created: now, updated: now });
  return {
    email: 'user@example.com', next: 1,
    // What would have disturbed someone: reminders left on, or invitations sent.
    alerts: [],
    calendars: [{
      id: 'user@example.com', summary: 'user@example.com', timeZone: 'America/New_York', primary: true, version: 1,
      events: [
        own('dentist0001', 'Dentist', day + 3 * DAY + 14 * HOUR, 45),
        own('standup0001', 'Team standup', day + DAY + 15 * HOUR, 15),
        own('birthday0001', 'Dinner for Mum', day + 9 * DAY + 23 * HOUR, 120),
      ],
    }],
  };
}
const etag = item => `"${item.version ?? item.updated}"`;
const calendarResource = (c, email) => ({
  kind: 'calendar#calendar', etag: etag(c), id: c.id, summary: c.summary,
  ...(c.description && { description: c.description }), ...(c.location && { location: c.location }),
  timeZone: c.timeZone, ...(!c.primary && { dataOwner: email }),
});
const listEntry = (c, email) => ({
  ...calendarResource(c, email), kind: 'calendar#calendarListEntry', accessRole: 'owner', defaultReminders: c.defaultReminders ?? [],
  ...(c.summaryOverride && { summaryOverride: c.summaryOverride }), ...(c.hidden && { hidden: true }), ...(c.primary && { primary: true }),
});
const KEPT = ['summary', 'description', 'location', 'colorId', 'transparency', 'visibility', 'extendedProperties', 'attendees'];
const eventResource = (e, calendar, zone, email) => ({
  kind: 'calendar#event', etag: etag(e), id: e.id, status: e.status ?? 'confirmed',
  created: new Date(e.created).toISOString(), updated: new Date(e.updated).toISOString(),
  ...Object.fromEntries(KEPT.filter(k => e[k] !== undefined).map(k => [k, e[k]])),
  creator: { email }, organizer: { email: calendar.id, displayName: calendar.summary, self: true },
  start: showTime(e.start, zone), end: showTime(e.end, zone),
  iCalUID: `${e.id}@google.com`, sequence: 0, reminders: e.reminders ?? { useDefault: true }, eventType: 'default',
});

const COMMON = ['fields', 'alt', 'prettyPrint', 'quotaUser', 'key'];
const CALENDAR_FIELDS = ['summary', 'description', 'location', 'timeZone'];

function readEvent(body, state, now) {
  const start = readTime(body.start, 'start'), end = readTime(body.end, 'end');
  if (!start.date !== !end.date) throw invalid('The start and end must both be timed or both be all-day.');
  // An end equal to the start is not covered by the documentation. ASSUMED refused.
  if (end.at <= start.at) throw new Refused(400, 'timeRangeEmpty', 'The specified time range is empty.', 'calendar');
  choice(body.transparency, 'transparency', ['opaque', 'transparent']);
  choice(body.visibility, 'visibility', ['default', 'public', 'private', 'confidential']);
  choice(body.status, 'status', ['confirmed', 'tentative']);
  if (body.id !== undefined && !/^[a-v0-9]{5,1024}$/.test(body.id)) throw invalid('Invalid resource id value.');
  if (body.attendees?.some(a => !a.email)) throw required('Missing attendee email.');
  const reminders = body.reminders;
  if (reminders) {
    only(reminders, ['useDefault', 'overrides'], 'reminders');
    const overrides = reminders.overrides ?? [];
    if (overrides.length && reminders.useDefault !== false) throw invalid('Overrides can be set only when useDefault is false.');
    if (overrides.length > 5) throw invalid('The maximum number of override reminders is 5.');
    for (const r of overrides) {
      if (!r.method || r.minutes === undefined) throw required('A reminder needs a method and minutes.');
      choice(r.method, 'method', ['email', 'popup']);
      if (!Number.isInteger(r.minutes) || r.minutes < 0 || r.minutes > 40320) throw invalid('Invalid reminder minutes.');
    }
  }
  const event = { id: body.id ?? scramble(`event ${state.next++}`), start, end, created: now, updated: now };
  for (const key of [...KEPT, 'reminders', 'status']) if (body[key] !== undefined) event[key] = body[key];
  return event;
}

// "An unspecified, stable order": the same every time, and never oldest first.
function unordered(events) {
  const sorted = events.map(e => [scramble(e.id, 8), e]).sort((a, b) => a[0] < b[0] ? -1 : 1).map(([, e]) => e);
  return sorted.every((e, i) => !i || sorted[i - 1].start.at <= e.start.at) ? sorted.reverse() : sorted;
}

// Splits results into pages. A token only works with the exact request it came from.
function page(all, query, size, uneven) {
  const same = scramble([...query].filter(([k]) => k !== 'pageToken').map(String).sort().join('&'), 12);
  const token = query.get('pageToken');
  const [from, number, request] = token === null ? [0, 1, same] : /^(\d+)w(\d+)x(\w+)$/.exec(token)?.slice(1).map((v, i) => i < 2 ? Number(v) : v) ?? [];
  if (request !== same) throw invalid('Invalid page token value.');
  // Events: "the resulting page may be less than this value, or none at all, even if there are more".
  let count = size;
  if (uneven && number === 1 && all.length > 1) count = Math.min(size, Math.ceil(all.length / 2));
  if (uneven && number === 2 && all.length > size) count = 0;
  const to = from + count;
  return { items: all.slice(from, to), ...(to < all.length ? { nextPageToken: `${to}w${number + 1}x${same}` } : { nextSyncToken: `sync${same}` }) };
}

// --- The simulator --------------------------------------------------------------------------------

// `limits` may be lowered in tests. Google gives the two creation numbers without a window ("a short
// period") and says they recover in "possibly several hours" and "possibly several months".
// ASSUMED windows: 6 hours and 90 days.
export function calendarSim({ clock = realClock, state = firstState(clock.now()), limits = {} } = {}) {
  const { perMinute = 600, calendars = 60, events = 100_000 } = limits;
  const minute = rateLimit(clock, perMinute, 60_000);
  const newCalendars = rateLimit(clock, calendars, 6 * HOUR), newEvents = rateLimit(clock, events, 90 * DAY);
  let refusals = 0;

  const routes = [
    ['GET', /^users\/me\/calendarList$/, LIST_READ, ['maxResults', 'minAccessRole', 'pageToken', 'showDeleted', 'showHidden'], ({ query, state }) => {
      flag(query, 'showDeleted');
      choice(query.get('minAccessRole'), 'minAccessRole', ['freeBusyReader', 'owner', 'reader', 'writer', 'writerWithoutPrivateAccess']);
      const shown = state.calendars.filter(c => !c.hidden || flag(query, 'showHidden')).map(c => listEntry(c, state.email));
      return { kind: 'calendar#calendarList', etag: '"list"', ...page(shown, query, whole(query, 'maxResults', 100, 1, 250)) };
    }],
    ['POST', /^calendars$/, CALENDAR_WRITE, [], ({ request, state }) => {
      const body = readBody(request, CALENDAR_FIELDS);
      if (!body.summary) throw required('Missing title.');
      if (body.timeZone) checkZone(body.timeZone);
      if (!newCalendars.take()) throw usedUp();
      // Without a timeZone, ASSUMED to follow the user's own calendar.
      const calendar = { timeZone: state.calendars.find(c => c.primary).timeZone, ...body, id: `c_${scramble(`calendar ${state.next++}`)}@group.calendar.google.com`, app: true, version: 1, events: [] };
      state.calendars.push(calendar);
      return calendarResource(calendar, state.email);
    }],
    ['PATCH', /^calendars\/([^/]+)$/, CALENDAR_WRITE, [], ({ request, state, calendar }) => {
      const body = readBody(request, CALENDAR_FIELDS);
      if (body.summary === '') throw required('Missing title.');
      if (body.timeZone) checkZone(body.timeZone);
      Object.assign(calendar, body).version++;
      return calendarResource(calendar, state.email);
    }],
    ['DELETE', /^calendars\/([^/]+)$/, CALENDAR_WRITE, [], ({ state, calendar }) => {
      if (calendar.primary) throw new Refused(403, 'forbidden', 'A primary calendar cannot be deleted.');
      state.calendars.splice(state.calendars.indexOf(calendar), 1);
    }],
    ['POST', /^calendars\/([^/]+)\/events$/, EVENT_WRITE, ['sendUpdates', 'sendNotifications', 'conferenceDataVersion', 'maxAttendees', 'supportsAttachments'], ({ request, query, state, calendar }) => {
      const sendUpdates = choice(query.get('sendUpdates'), 'sendUpdates', ['all', 'externalOnly', 'none']) ?? 'externalOnly';
      const event = readEvent(readBody(request, [...KEPT, 'id', 'start', 'end', 'reminders', 'status']), state, clock.now());
      if (calendar.events.some(e => e.id === event.id)) throw new Refused(409, 'duplicate', 'The requested identifier already exists.');
      if (!newEvents.take()) throw usedUp();
      calendar.events.push(event);
      if (event.reminders?.useDefault !== false || event.reminders.overrides?.length) state.alerts.push(`reminder: ${event.id}`);
      if (event.attendees?.length && sendUpdates !== 'none') state.alerts.push(`invitation: ${event.id}`);
      return eventResource(event, calendar, calendar.timeZone, state.email);
    }],
    ['GET', /^calendars\/([^/]+)\/events$/, EVENT_READ, ['maxResults', 'orderBy', 'pageToken', 'showDeleted', 'singleEvents', 'timeMax', 'timeMin', 'timeZone'], ({ query, state, calendar }) => {
      const single = flag(query, 'singleEvents'), order = choice(query.get('orderBy'), 'orderBy', ['startTime', 'updated']);
      flag(query, 'showDeleted');
      if (order === 'startTime' && !single) throw invalid('The requested ordering is not available for the particular query.');
      const min = query.has('timeMin') ? instant(query.get('timeMin'), 'timeMin') : -Infinity;
      const max = query.has('timeMax') ? instant(query.get('timeMax'), 'timeMax') : Infinity;
      if (min >= max) throw new Refused(400, 'timeRangeEmpty', 'The specified time range is empty.', 'calendar');
      const zone = query.has('timeZone') ? checkZone(query.get('timeZone')) : calendar.timeZone;
      let found = unordered(calendar.events.filter(e => e.end.at > min && e.start.at < max));
      if (order) found = found.sort((a, b) => order === 'updated' ? a.updated - b.updated : a.start.at - b.start.at);
      const { items, ...rest } = page(found, query, whole(query, 'maxResults', 250, 1, 2500), true);
      return {
        kind: 'calendar#events', etag: etag(calendar), summary: calendar.summary, updated: new Date(Math.max(0, ...calendar.events.map(e => e.updated))).toISOString(),
        timeZone: calendar.timeZone, accessRole: 'owner', defaultReminders: calendar.defaultReminders ?? [], ...rest,
        items: items.map(e => eventResource(e, calendar, zone, state.email)),
      };
    }],
  ];

  function answer(request, sim) {
    const { method, path, query, headers } = request, state = sim.state;
    if (sim.revoked || headers.get('authorization') !== `Bearer ${sim.token}`) throw REFUSALS[401]();
    // Failed requests count too. "Each patch request consumes three quota units."
    for (let units = method === 'PATCH' ? 3 : 1; units > 0; units--) if (!minute.take()) throw TOO_FAST[refusals++ % 3]();
    const place = path.replace('/calendar/v3/', '');
    const [, pattern, scopes, params, run] = routes.find(([verb, p]) => verb === method && p.test(place)) ?? [];
    if (!run) throw notFound();
    const allowed = scopes.map(s => SCOPE + s).filter(s => sim.scopes.includes(s));
    // The Calendar error guide does not show this error. The status, reason and message are ASSUMED.
    if (!allowed.length) throw new Refused(403, 'insufficientPermissions', 'Request had insufficient authentication scopes.');
    for (const key of query.keys()) if (!params.includes(key) && !COMMON.includes(key)) throw invalid(`The simulator does not know the parameter "${key}" here`);
    let calendar;
    const id = pattern.exec(place)[1];
    if (id !== undefined) {
      let name;
      try { name = decodeURIComponent(id); } catch { throw invalid('Invalid calendar id'); }
      calendar = state.calendars.find(c => name === 'primary' ? c.primary : c.id === name);
      // Holding only calendar.app.created, other calendars are out of reach. ASSUMED to answer 404.
      if (!calendar || !calendar.app && allowed.every(s => s.endsWith('.app.created'))) throw notFound();
    }
    const data = run({ request, query, state, calendar });
    if (data === undefined) return reply(204);
    return reply(200, query.has('fields') ? pick(data, query.get('fields')) : data);
  }

  const sim = createSim({
    name: 'Google Calendar', serves: ['https://www.googleapis.com/calendar/v3/'], clock, state,
    route: async (request, sim) => {
      try { return answer(request, sim); } catch (error) { if (error instanceof Refused) return error.reply(); throw error; }
    },
    refuse: status => REFUSALS[status]?.().reply() ?? new Refused(status, status < 500 ? 'invalid' : 'backendError', 'Simulated trouble').reply(),
    view: state => state.calendars.filter(c => !c.primary).map(c => ({
      id: c.id, name: c.summary, kind: 'calendar',
      items: [...c.events].sort((a, b) => a.start.at - b.start.at).map(e => `${show(e.start.at, 'UTC').slice(0, 16).replace('T', ' ')} ${e.summary ?? '(No title)'}`),
    })),
    tamper: (state, kind, id) => {
      const calendar = state.calendars.find(c => c.id === id && !c.primary);
      if (!calendar?.events.length) return false;
      const at = Math.floor(calendar.events.length / 2), event = calendar.events[at];
      if (kind === 'remove') calendar.events.splice(at, 1);
      else if (kind === 'move' || kind === 'edit') for (const end of [event.start, event.end]) end.at += kind === 'move' ? 5 * 60_000 : DAY;
      else return false;
      return true;
    },
  });
  sim.scopes = [`${SCOPE}.app.created`, `${SCOPE}.calendarlist.readonly`];
  return sim;
}
