// A simulated Habitica, written from its own source code. Facts, sources and open questions are in
// docs/apis/habitica.md. Where the source can't tell, or this is stricter on purpose, it says ASSUMED.
import { createSim, realClock, reply } from './kit.js';

const API = '/api/v3', MINUTE = 60_000;
const TYPES = ['habit', 'daily', 'todo', 'reward'], LISTS = [...TYPES.map(t => `${t}s`), 'completedTodos', '_allCompletedTodos'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// What a browser may send from another site, from middlewares/cors.js.
const ALLOWED_HEADERS = ['authorization', 'content-type', 'accept', 'content-encoding', 'x-requested-with', 'x-api-user', 'x-api-key', 'x-client'];
const uuid = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
// Made up. `x-client` needs the tool maker's user ID, which is a different person.
export const LOGIN = { user: '5150aaaa-0000-4000-8000-00000000cafe', key: '5150bbbb-0000-4000-8000-00000000beef' };
export const CLIENT = '5150cccc-0000-4000-8000-00000000f00d-WWDB';

const NAMES = { 400: 'BadRequest', 401: 'NotAuthorized', 403: 'Forbidden', 404: 'NotFound', 408: 'RequestTimeout', 429: 'TooManyRequests' };
const TEXTS = { 401: 'Not authorized.', 403: 'Access forbidden.', 404: 'Not found.', 408: 'The request timed out.', 429: 'This User ID or IP address has been rate limited due to an excess amount of requests to the Habitica API v3.' };
const problem = (status, message = TEXTS[status] ?? 'An unexpected error occurred.', more = {}) => ({ status, body: { success: false, error: NAMES[status] ?? 'InternalServerError', message, ...more } });
const no = (...args) => { throw problem(...args); };
const badParams = (param, msg, value) => no(400, 'Invalid request parameters.', { errors: [{ message: msg, param, value }] });
const invalid = (path, message, value) => no(400, 'validation failed', { errors: [{ message, path, value }] });

function firstState() {
  const work = uuid(1), quest = uuid(2);
  const task = (n, type, text, more = {}) => ({ id: uuid(n), type, text, notes: '', value: 0, tags: [], ...more });
  return {
    next: 100,
    tags: [{ id: work, name: 'Work' }, { id: quest, name: 'WWDB cover 0badcafe', challenge: true }], // a challenge somebody named to cause trouble
    tasks: [
      task(10, 'habit', 'Take the stairs', { value: 3.27 }), task(11, 'daily', 'Water the plants', { tags: [work] }), task(12, 'todo', 'Book the dentist', { completed: false }),
      task(13, 'reward', 'Ice cream', { value: 20, notes: 'Two scoops', tags: [work] }), task(14, 'reward', 'One nap', { value: 5 }),
    ],
    order: { habits: [uuid(10)], dailys: [uuid(11)], todos: [uuid(12)], rewards: [uuid(13), uuid(14)] },
  };
}

export function habiticaSim({ clock = realClock, state = firstState(), perMinute = 30 } = {}) {
  // A fixed window for each user ID, which starts with the first request. Refused requests count too.
  const windows = new Map();
  function meter(who, cost) {
    const now = clock.now();
    let w = windows.get(who);
    if (!w || now >= w.ends) windows.set(who, w = { used: 0, ends: now + MINUTE });
    w.used += cost;
    const left = Math.max(0, perMinute - w.used), over = w.used > perMinute;
    return { over, headers: { 'X-RateLimit-Limit': String(perMinute), 'X-RateLimit-Remaining': String(left), 'X-RateLimit-Reset': String(new Date(w.ends)), ...(left < 1 && { 'Retry-After': String((w.ends - now) / 1000) }) } };
  }
  const newId = () => uuid(state.next++);
  const respond = (status, data) => ({ status, body: { success: true, data, notifications: [], userV: 1, appVersion: '5.0.0' } });
  const only = (object, ...names) => { for (const k of Object.keys(object)) if (!names.includes(k)) no(400, `This simulator does not know "${k}".`); }; // ASSUMED: the real one ignores what it doesn't know
  const tagOf = id => { if (!UUID.test(id)) badParams('tagId', '"tagId" must be a valid UUID corresponding to a tag belonging to the user.', id); return state.tags.find(t => t.id === id) ?? no(404, 'No tag item was found with given id.'); };
  const nameOf = body => { only(body, 'name'); if (typeof body.name !== 'string' || !body.name) invalid('name', 'Path `name` is required.', body.name); return body.name; };

  function newTask(given) {
    if (!given || !TYPES.includes(given.type)) no(400, 'Task type must be one of "habit", "daily", "todo", "reward".');
    only(given, 'type', 'text', 'notes', 'value', 'tags');
    const { type, text, notes = '', tags = [] } = given;
    let { value = 0 } = given;
    if (typeof text !== 'string' || !text) invalid('text', 'Path `text` is required.', text);
    if (typeof value !== 'number') invalid('value', 'Cast to Number failed', value); // ASSUMED: the real one reads numbers in text
    if (type !== 'reward') value = 0;
    if (value < 0) invalid('value', 'Reward cost should be a positive number or 0.', value);
    // A tag that doesn't exist is accepted, as in the source.
    if (!Array.isArray(tags) || !tags.every(t => UUID.test(t))) invalid('tags', 'Invalid uuid for task tags.', tags);
    return { id: newId(), type, text, notes, value: Math.floor(value), tags: [...tags], ...(type === 'todo' && { completed: false }) };
  }
  const show = t => ({ priority: 1, attribute: 'str', challenge: {}, group: {}, reminders: [], byHabitica: false, ...structuredClone(t), _id: t.id, userId: sim.token.user });
  function listed(type) {
    const wanted = state.tasks.filter(t => (type?.endsWith('ompletedTodos') ? t.completed : !t.completed && (!type || `${t.type}s` === type)));
    const order = Object.values(state.order).flat(), at = t => { const i = order.indexOf(t.id); return i < 0 ? Infinity : i; };
    return wanted.map(t => [at(t), t]).sort(([a], [b]) => (a === b ? 0 : a - b)).map(([, t]) => show(t)); // those without a place go last
  }

  const routes = [
    ['GET', /^\/status$/, () => respond(200, { status: 'up' })],
    ['GET', /^\/tags$/, () => respond(200, structuredClone(state.tags))],
    ['POST', /^\/tags$/, ({ body }) => { const tag = { id: newId(), name: nameOf(body) }; state.tags.push(tag); return respond(201, { ...tag }); }],
    ['GET', /^\/tags\/([^/]+)$/, (_, id) => respond(200, { ...tagOf(id) })],
    ['PUT', /^\/tags\/([^/]+)$/, ({ body }, id) => { const tag = tagOf(id); tag.name = nameOf(body); return respond(200, { ...tag }); }],
    // Takes the tag off every task, and leaves the tasks.
    ['DELETE', /^\/tags\/([^/]+)$/, (_, id) => {
      const tag = tagOf(id);
      state.tags = state.tags.filter(t => t !== tag);
      for (const t of state.tasks) t.tags = t.tags.filter(x => x !== id);
      return respond(200, {});
    }],
    ['GET', /^\/tasks\/user$/, ({ query }) => {
      only(query, 'type', 'history');
      if (query.type !== undefined && !LISTS.includes(query.type)) badParams('type', 'Task type must be one of "habits", "dailys", "todos", "rewards", "completedTodos".', query.type);
      if (query.history !== undefined && !['true', 'false', '0', '1'].includes(query.history)) badParams('history', 'history must be a boolean', query.history);
      return respond(200, listed(query.type));
    }],
    ['POST', /^\/tasks\/user$/, ({ body }) => {
      const made = (Array.isArray(body) ? body : [body]).map(newTask); // all are checked before any is kept
      // Each goes in front of the one before, so the last one sent ends up on top.
      for (const t of made) state.order[`${t.type}s`].unshift(t.id);
      // They are then saved one by one at the same time, so trouble can leave some of them behind.
      const kept = sim.saveOnly === null ? made : made.slice(0, sim.saveOnly);
      state.tasks.push(...kept);
      if (kept.length < made.length) { sim.saveOnly = null; no(500); }
      return respond(201, made.length === 1 ? show(made[0]) : made.map(show));
    }],
    ['DELETE', /^\/tasks\/([^/]+)$/, (_, id) => {
      const t = state.tasks.find(x => x.id === id) ?? no(404, 'Task not found.');
      if (t.challenge) no(401, "A task belonging to a challenge can't be deleted.");
      state.tasks = state.tasks.filter(x => x !== t);
      state.order[`${t.type}s`] = state.order[`${t.type}s`].filter(x => x !== id);
      return respond(200, {});
    }],
  ];

  function answer({ method, path, query, headers, body }) {
    for (const name of headers.keys()) if (!ALLOWED_HEADERS.includes(name)) throw new TypeError('Failed to fetch'); // the browser would block it
    const user = headers.get('x-api-user'), key = headers.get('x-api-key'), { over, headers: limits } = meter(user ?? 'ip', user ? 1 : 5);
    let out;
    try {
      if (over) no(429);
      const asked = path.slice(API.length), [, , handle] = routes.find(([m, p]) => m === method && p.test(asked)) ?? no(404);
      if (asked !== '/status') {
        // ASSUMED: missing or odd x-client headers are refused. A server setting decides the first, and only the guidelines ask for the format.
        if (!/^[0-9a-f-]{36}-\S+$/.test(headers.get('x-client') ?? '')) no(400, 'Missing x-client headers.');
        if (!user || !key) no(401, 'Missing authentication headers.');
        if (sim.revoked || user !== sim.token.user || key !== sim.token.key) throw { status: 401, body: { success: false, error: 'invalid_credentials', message: 'There is no account that uses those credentials.' } };
      }
      let data = {};
      if (body) {
        if (!headers.get('content-type')?.startsWith('application/json')) no(400, 'This simulator reads JSON only.'); // ASSUMED: the real one also reads form fields
        try { data = JSON.parse(body); } catch { no(400, 'Unexpected token in JSON'); }
      }
      if (!asked.startsWith('/tasks/user') || method !== 'GET') only(Object.fromEntries(query));
      const [, id] = routes.find(([m, p]) => m === method && p.test(asked))[1].exec(asked);
      out = handle({ query: Object.fromEntries(query), body: data }, id);
    } catch (e) { if (!e.status) throw e; out = e; }
    return reply(out.status, out.body, limits);
  }

  const inside = (s, id) => s.order.rewards.filter(r => s.tasks.some(t => t.id === r && t.tags.includes(id)));
  const sim = createSim({
    name: 'habitica', clock, state, token: { ...LOGIN },
    serves: [`https://habitica.com${API}/`],
    onState: next => { state = next; },
    route: async request => answer(request),
    refuse: status => { const { body } = problem(status); return reply(status, body, status === 429 ? { 'Retry-After': '41.5' } : {}); },
    view: s => s.tags.filter(t => !t.challenge).map(t => ({ id: t.id, name: t.name, kind: 'tag', items: inside(s, t.id).map(id => s.tasks.find(x => x.id === id)).map(x => `${x.text}: ${x.value.toLocaleString('en')} gold`) })),
    tamper(s, kind, id) {
      const ids = inside(s, id), last = s.tasks.find(t => t.id === ids.at(-1)), { rewards } = s.order;
      if (!last) return false;
      if (kind === 'move') { // drags the last one above its neighbour
        if (ids.length < 2) return false;
        const a = rewards.indexOf(ids.at(-2)), b = rewards.indexOf(last.id);
        [rewards[a], rewards[b]] = [rewards[b], rewards[a]];
      } else if (kind === 'remove') {
        s.tasks = s.tasks.filter(t => t !== last);
        s.order.rewards = rewards.filter(r => r !== last.id);
      } else if (kind === 'edit') last.value += last.value % 2 ? -1 : 1; // a price only one piece of gold off
      else return false;
      return true;
    },
  });
  sim.saveOnly = null; // set to a number to have the next batch of tasks fail after saving that many
  return sim;
}
