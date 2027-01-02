// A simulated Todoist, written from its official documentation. Facts, sources and open questions are in
// docs/apis/todoist.md. Where the documentation leaves a choice, this picks the one hardest on a connector and says
// ASSUMED. It knows only the requests, commands and fields below and refuses the rest, so a wrong call fails loudly.
import { createSim, rateLimit, realClock, reply, seeded } from './kit.js';

const API = '/api/v1/', WINDOW = 15 * 60_000, UUID_DAYS = 14 * 86_400_000;
export const LIMITS = { tasksPerProject: 300, sectionsPerProject: 20, projects: 5, requests: 1000, commands: 100, body: 1024 * 1024, content: 500, reminders: 700 };
const SPARE_PROJECTS = 2; // "a couple of projects beyond the plan limit"
const LETTERS = '23456789CFGHJMPQRVWXcfghjmpqrvwx';

// ---------- refusals ----------
// The shape is documented. Most tags and every code number are ASSUMED.
class Refused extends Error {
  constructor(http_code, error_tag, error, error_extra = {}) { super(error); this.body = { error, error_code: http_code, error_extra, error_tag, http_code }; }
}
const no = (status, tag, message, extra) => { throw new Refused(status, tag, message, extra); };
const bad = (argument, expected = 'invalid') => no(400, 'INVALID_ARGUMENT_VALUE', 'Invalid argument value', { argument, expected });
const gone = what => no(404, `${what.toUpperCase()}_NOT_FOUND`, `${what} not found`);

// ---------- checking what was sent ----------
const text = (max = Infinity, min = 0) => (v, name) => { // ASSUMED: trimmed, and too long is refused
  if (typeof v !== 'string') bad(name, 'string');
  const clean = v.trim();
  return clean.length >= min && clean.length <= max ? clean : bad(name, `${min} to ${max} characters`);
};
const flag = (v, name) => (typeof v === 'boolean' ? v : bad(name, 'boolean'));
const whole = (min, max) => (v, name) => (Number.isInteger(v) && v >= min && v <= max ? v : bad(name, `a whole number from ${min} to ${max}`));
const ref = (v, name) => (typeof v === 'string' && v ? v : bad(name, 'an id'));
const order = whole(-(2 ** 31), 2 ** 31 - 1), priority = whole(1, 4);
const list = check => (v, name) => (Array.isArray(v) ? v.map(x => check(x, name)) : bad(name, 'a list'));
const fields = (shape, needed = []) => (v, name = 'args') => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(name, 'an object');
  for (const key of Object.keys(v)) if (!Object.hasOwn(shape, key)) bad(key, 'a field this simulator knows');
  for (const key of needed) if (v[key] === undefined) no(400, 'ARGUMENT_MISSING', 'Required argument is missing', { argument: key });
  return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, shape[key](x, key)]));
};

// A date object for a floating time or a whole day. ASSUMED: read strictly, and returned with six zeros.
const DATE = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d):(\d\d)(?:\.0{1,6})?)?$/;
function due(v) {
  if (v === null) return null;
  const { date, timezone = null, lang = 'en', is_recurring = false } = fields({ date: text(), timezone: x => x, lang: text(), is_recurring: flag, string: () => bad('due.string', 'a date, because this simulator does not read words') }, ['date'])(v, 'due');
  if (timezone !== null) bad('due.timezone', 'null, because this simulator only has floating times');
  if (is_recurring) bad('due.is_recurring', 'false, because a date object cannot recur');
  const m = DATE.exec(date) ?? bad('due.date', 'YYYY-MM-DDTHH:MM:SS');
  const t = new Date(`${date.slice(0, 10)}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}Z`);
  if (Number.isNaN(+t) || t.toISOString().slice(0, 10) !== date.slice(0, 10)) bad('due.date', 'a real date');
  return { date: m[4] ? `${date.slice(0, 19)}.000000` : date, timezone: null, string: m[4] ? `${date.slice(0, 10)} ${m[4]}:${m[5]}` : date, lang, is_recurring: false };
}

// ---------- the state ----------
const project = (id, name, now, more) => ({ id, name, description: '', parent_id: null, inbox_project: false, is_shared: false, is_archived: false, child_order: 1, created_at: new Date(now).toISOString(), ...more });
const section = (id, project_id, name, now, more) => ({ id, project_id, name, description: null, section_order: 1, is_archived: false, added_at: new Date(now).toISOString(), ...more });
const task = (id, project_id, content, now, more) => ({ id, project_id, section_id: null, parent_id: null, content, description: '', priority: 1, due: null, child_order: 1, labels: [], checked: false, added_at: new Date(now).toISOString(), ...more });
// What the person had before WWDB came along.
const firstState = now => ({
  made: 0, uuids: {}, reminders: [],
  projects: [project('inboxProject2222', 'Inbox', now, { inbox_project: true }), project('homeProject22222', 'Home', now, { description: 'Everything that leaks' })],
  sections: [section('gardenSection222', 'homeProject22222', 'Garden', now)],
  tasks: [
    task('ownTask222222222', 'inboxProject2222', 'Renew passport', now, { due: due({ date: '2031-05-01T09:00:00' }) }),
    task('ownTask333333333', 'homeProject22222', 'Water the tomatoes', now, { section_id: 'gardenSection222', priority: 4 }),
  ],
});

export function todoistSim({ clock = realClock, state = firstState(clock.now()), limits = {} } = {}) {
  const max = { ...LIMITS, ...limits }, gate = rateLimit(clock, max.requests, WINDOW);

  // ASSUMED: ids look random and say nothing about age.
  const newId = () => { const r = seeded(++state.made * 7919); return '6' + Array.from({ length: 15 }, () => LETTERS[Math.floor(r() * LETTERS.length)]).join(''); };
  const iso = () => new Date(clock.now()).toISOString();
  const find = (kind, what, id) => state[`${kind}s`].find(x => x.id === id) ?? gone(what);
  const theProject = id => { const p = find('project', 'Project', id); return p.is_archived ? no(403, 'PROJECT_ARCHIVED', 'The project is archived') : p; };
  const theSection = id => { const s = find('section', 'Section', id); theProject(s.project_id); return s; };
  const theTask = id => { const t = find('task', 'Item', id); theProject(t.project_id); return t; };
  const sectionsOf = id => state.sections.filter(s => s.project_id === id && !s.is_archived);
  const hidden = t => t.checked || state.projects.find(p => p.id === t.project_id)?.is_archived || state.sections.find(s => s.id === t.section_id)?.is_archived;
  const active = () => state.tasks.filter(t => !hidden(t));
  const next = (items, field) => items.reduce((most, x) => Math.max(most, x[field]), 0) + 1;
  // ASSUMED: a full project or account is a 403 for that command.
  const room = (used, limit, what) => used < limit || no(403, `MAX_${what.toUpperCase()}_LIMIT_REACHED`, `Maximum number of ${what} reached`);
  const personal = () => state.projects.filter(p => !p.inbox_project && !p.is_archived).length;
  const roomForProject = () => room(personal(), max.projects + SPARE_PROJECTS, 'projects');

  function dropTasks(matches) { // with their sub-tasks and reminders
    const out = new Set(state.tasks.filter(matches).map(t => t.id));
    for (let size = -1; size < out.size;) { size = out.size; for (const t of state.tasks) if (out.has(t.parent_id)) out.add(t.id); }
    state.tasks = state.tasks.filter(t => !out.has(t.id));
    state.reminders = state.reminders.filter(r => !out.has(r.item_id));
  }
  function dropProject(id) {
    for (const child of state.projects.filter(p => p.parent_id === id)) dropProject(child.id);
    dropTasks(t => t.project_id === id);
    state.sections = state.sections.filter(s => s.project_id !== id);
    state.projects = state.projects.filter(p => p.id !== id);
  }

  // ---------- commands ----------
  // [fields, required ones, what it does]. One that makes something returns its id.
  const ID = { id: ref }, TASK = { content: text(max.content, 1), description: text(), due, priority, labels: list(text()) };
  const COMMANDS = {
    project_add: [{ name: text(120, 1), description: text(), parent_id: ref }, ['name'], a => {
      if (a.parent_id) theProject(a.parent_id);
      roomForProject();
      const p = project(newId(), a.name, clock.now(), { description: a.description ?? '', parent_id: a.parent_id ?? null, child_order: next(state.projects, 'child_order') });
      state.projects.push(p);
      return p.id;
    }],
    project_update: [{ ...ID, name: text(120, 1), description: text() }, ['id'], ({ id, ...a }) => { Object.assign(theProject(id), a); }],
    project_archive: [ID, ['id'], ({ id }) => { const p = theProject(id); if (p.inbox_project) no(403, 'FORBIDDEN', 'The Inbox cannot be archived'); p.is_archived = true; }],
    project_unarchive: [ID, ['id'], ({ id }) => { roomForProject(); find('project', 'Project', id).is_archived = false; }],
    project_delete: [ID, ['id'], ({ id }) => { if (find('project', 'Project', id).inbox_project) no(403, 'FORBIDDEN', 'The Inbox cannot be deleted'); dropProject(id); }],
    section_add: [{ name: text(2048, 1), project_id: ref, section_order: order }, ['name', 'project_id'], a => {
      const { id } = theProject(a.project_id);
      room(sectionsOf(id).length, max.sectionsPerProject, 'sections');
      const s = section(newId(), id, a.name, clock.now(), { section_order: a.section_order ?? next(sectionsOf(id), 'section_order') });
      state.sections.push(s);
      return s.id;
    }],
    section_update: [{ ...ID, name: text(2048, 1), description: v => (v === null ? null : text()(v, 'description')) }, ['id'], ({ id, ...a }) => { Object.assign(theSection(id), a); }],
    section_archive: [ID, ['id'], ({ id }) => { theSection(id).is_archived = true; }],
    section_unarchive: [ID, ['id'], ({ id }) => { const s = theSection(id); room(sectionsOf(s.project_id).length, max.sectionsPerProject, 'sections'); s.is_archived = false; }],
    section_delete: [ID, ['id'], ({ id }) => { theSection(id); dropTasks(t => t.section_id === id); state.sections = state.sections.filter(s => s.id !== id); }],
    item_add: [{ ...TASK, project_id: ref, section_id: v => (v === null ? null : ref(v, 'section_id')), parent_id: ref, child_order: order, auto_reminder: flag, auto_parse_labels: flag }, ['content'], ({ auto_reminder = true, auto_parse_labels = false, ...a }) => {
      const above = a.parent_id && theTask(a.parent_id), inside = a.section_id && theSection(a.section_id);
      if (inside?.is_archived) no(403, 'SECTION_ARCHIVED', 'The section is archived');
      const { id } = theProject(above?.project_id ?? a.project_id ?? inside?.project_id ?? state.projects.find(p => p.inbox_project).id);
      if (inside && inside.project_id !== id) bad('section_id', 'a section of that project');
      room(active().filter(t => t.project_id === id).length, max.tasksPerProject, 'items');
      const beside = state.tasks.filter(t => t.project_id === id && t.section_id === (a.section_id ?? null));
      if (auto_parse_labels) a.labels = [...a.labels ?? [], ...[...a.content.matchAll(/(?:^| )@(\S+)/g)].map(m => m[1])];
      const t = task(newId(), id, a.content, clock.now(), { child_order: next(beside, 'child_order'), section_id: above?.section_id ?? null, ...a, project_id: id });
      state.tasks.push(t);
      // ASSUMED: unless it is switched off, a task with a time gets the user's automatic reminder.
      if (auto_reminder && t.due?.date.includes('T') && state.reminders.length < max.reminders) state.reminders.push({ id: newId(), item_id: t.id, type: 'relative', minute_offset: 30 });
      return t.id;
    }],
    item_update: [{ ...ID, ...TASK }, ['id'], ({ id, ...a }) => { Object.assign(theTask(id), a); }],
    item_complete: [ID, ['id'], ({ id }) => { const t = theTask(id); for (const x of state.tasks) if (x === t || x.parent_id === id) x.checked = true; }],
    item_delete: [ID, ['id'], ({ id }) => { theTask(id); dropTasks(t => t.id === id); }],
    item_reorder: [{ items: list(fields({ id: ref, child_order: order }, ['id', 'child_order'])) }, ['items'], ({ items }) => { for (const i of items) theTask(i.id).child_order = i.child_order; }],
  };
  // Keys whose value may be a temporary id from earlier in the same request.
  const REFS = ['id', 'project_id', 'section_id', 'parent_id'];

  function sync(request) {
    const type = request.headers.get('content-type') ?? '';
    if (!type.startsWith('application/x-www-form-urlencoded')) no(400, 'BAD_REQUEST', 'Send the body as application/x-www-form-urlencoded');
    if (new TextEncoder().encode(request.body).length > max.body) no(413, 'REQUEST_TOO_LARGE', 'The request body is over 1 MiB');
    const form = request.form();
    for (const name of Object.keys(form)) if (name !== 'commands') bad(name, 'only commands. This simulator does not read through sync');
    let commands;
    try { commands = JSON.parse(form.commands); } catch { bad('commands', 'a JSON array'); }
    if (!Array.isArray(commands) || !commands.length) bad('commands', 'a JSON array');
    // These two refuse the whole request, as documented. The rest is one command at a time.
    if (commands.length > max.commands) no(400, 'MAX_COMMANDS_REACHED', `Maximum ${max.commands} commands a request`);
    if (commands.some(c => typeof c?.uuid !== 'string' || !c.uuid)) no(400, 'ARGUMENT_MISSING', 'Required argument is missing', { argument: 'uuid' });
    if (new Set(commands.map(c => c.uuid)).size < commands.length) bad('uuid', 'a new uuid for each command');

    const sync_status = {}, temp_id_mapping = {};
    for (const [uuid, at] of Object.entries(state.uuids)) if (at <= clock.now() - UUID_DAYS) delete state.uuids[uuid];
    for (const { type, uuid, args, temp_id, ...others } of commands) {
      if (Object.hasOwn(state.uuids, uuid)) { sync_status[uuid] = 'ok'; continue; } // not done again, and no id this time
      try {
        for (const name of Object.keys(others)) bad(name, 'a field of a command');
        if (!Object.hasOwn(COMMANDS, type)) no(400, 'UNKNOWN_COMMAND', `Unknown or unsimulated command ${type}`);
        const [shape, needed, run] = COMMANDS[type], clean = fields(shape, needed)(args);
        for (const name of REFS) if (Object.hasOwn(temp_id_mapping, clean[name])) clean[name] = temp_id_mapping[clean[name]];
        const id = run(clean);
        if (id && temp_id !== undefined) temp_id_mapping[temp_id] = id;
        state.uuids[uuid] = clock.now();
        sync_status[uuid] = 'ok';
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        sync_status[uuid] = e.body;
      }
    }
    return { full_sync: false, sync_token: 'simulated-sync-token', sync_status, temp_id_mapping };
  }

  // ---------- lists ----------
  const showTask = ({ id, ...t }) => structuredClone({ id, user_id: '2222222', ...t, added_by_uid: '2222222', assigned_by_uid: null, responsible_uid: null, deadline: null, duration: null, is_deleted: false, is_collapsed: false, completed_at: null, updated_at: t.added_at, day_order: -1 });
  const showSection = s => structuredClone({ user_id: '2222222', ...s, is_deleted: false, is_collapsed: false, archived_at: null, updated_at: s.added_at });
  const showProject = p => structuredClone({ ...p, color: 'charcoal', is_deleted: false, is_favorite: false, is_frozen: false, is_collapsed: false, can_assign_tasks: false, view_style: 'list', default_order: 0, updated_at: p.created_at });
  const LISTS = {
    projects: [[], () => state.projects.filter(p => !p.is_archived).map(showProject)],
    'projects/archived': [[], () => state.projects.filter(p => p.is_archived).map(showProject)],
    sections: [['project_id'], ({ project_id }) => {
      if (project_id !== undefined) find('project', 'Project', project_id);
      const off = new Set(state.projects.filter(p => p.is_archived).map(p => p.id));
      return state.sections.filter(s => !s.is_archived && !off.has(s.project_id) && (project_id ?? s.project_id) === s.project_id).map(showSection);
    }],
    'sections/archived': [['project_id'], ({ project_id = bad('project_id') }) => { find('project', 'Project', project_id); return state.sections.filter(s => s.is_archived && s.project_id === project_id).map(showSection); }],
    tasks: [['project_id', 'section_id'], ({ project_id, section_id }) => {
      if (project_id !== undefined) find('project', 'Project', project_id);
      // ASSUMED: nothing is said about a section that is gone.
      return active().filter(t => (project_id ?? t.project_id) === t.project_id && (section_id ?? t.section_id) === t.section_id).map(showTask);
    }],
  };
  function page([known, read], query) {
    const given = {};
    for (const [name, value] of query) {
      if (![...known, 'limit', 'cursor'].includes(name) || name in given || !value) bad(name);
      given[name] = value;
    }
    const { limit = '50', cursor, ...filter } = given;
    if (!/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > 200) bad('limit', '1 to 200');
    // ASSUMED: sorted by id, which is no useful order.
    const all = read(filter).sort((a, b) => (a.id < b.id ? -1 : 1)), asked = JSON.stringify([filter, limit]);
    let from = 0;
    if (cursor !== undefined) {
      let back;
      try { back = JSON.parse(decodeURIComponent(atob(cursor))); } catch { bad('cursor'); }
      if (back.asked !== asked) bad('cursor');
      ({ from } = back);
    }
    // ASSUMED: a cursor is a position, and the first page of a long list is half full.
    const to = from + (from === 0 && all.length > 20 ? Math.min(+limit, all.length >> 1) : +limit);
    return { results: all.slice(from, to), next_cursor: to < all.length ? btoa(encodeURIComponent(JSON.stringify({ from: to, asked }))) : null };
  }

  const refusal = body => reply(body.http_code, body, body.error_extra.retry_after ? { 'Retry-After': String(body.error_extra.retry_after) } : {});
  const tooMany = () => new Refused(429, 'LIMITS_REACHED', 'Too many requests. Please try again later.', { retry_after: 60 });
  return createSim({
    name: 'Todoist', serves: [`https://api.todoist.com${API}`], state, clock, onState: fresh => { state = fresh; },
    async route(request, sim) {
      // Todoist's own SDK says a browser may not send X-Request-Id. ASSUMED for every header but these.
      for (const name of request.headers.keys()) if (!['authorization', 'accept', 'content-type'].includes(name)) throw new TypeError('Failed to fetch');
      try {
        if (sim.revoked || request.headers.get('authorization') !== `Bearer ${sim.token}`) no(401, 'AUTH_INVALID_TOKEN', 'Unauthorized');
        if (!gate.take()) throw tooMany();
        const what = request.path.slice(API.length);
        if (what === 'sync' && request.method === 'POST') { if ([...request.query].length) bad('query'); return reply(200, sync(request)); }
        if (request.method !== 'GET' || !Object.hasOwn(LISTS, what)) no(404, 'NOT_FOUND', 'Not found, or not simulated');
        return reply(200, page(LISTS[what], request.query));
      } catch (e) { if (e instanceof Refused) return refusal(e.body); throw e; }
    },
    refuse: status => refusal(status === 429 ? tooMany().body : new Refused(status, status === 401 ? 'AUTH_INVALID_TOKEN' : 'INTERNAL_ERROR', 'Simulated trouble').body),
    view: s => s.sections.filter(x => !x.is_archived && !s.projects.find(p => p.id === x.project_id)?.is_archived)
      .map(x => ({ id: x.id, name: x.name, kind: 'section', items: inOrder(s, x.id).map(describe) })),
    tamper(s, kind, id) {
      const tasks = inOrder(s, id), at = tasks.length >> 1, one = tasks[at];
      if (!one) return false;
      if (kind === 'remove') s.tasks.splice(s.tasks.indexOf(one), 1);
      else if (kind === 'move') {
        if (tasks.length < 2) return false;
        const other = tasks[at - 1];
        [one.child_order, other.child_order] = [other.child_order, one.child_order];
      } else if (kind === 'edit') one.priority = one.priority % 4 + 1;
      else return false;
      return true;
    },
  });
}

const inOrder = (s, id) => s.tasks.filter(t => t.section_id === id && !t.checked).sort((a, b) => a.child_order - b.child_order);
// What the apps show. Priority 4 is the red flag.
const describe = t => [t.content, t.due?.date.slice(0, 16).replace('T', ' '), ['', 'p3', 'p2', 'p1'][t.priority - 1]].filter(Boolean).join(', ');
