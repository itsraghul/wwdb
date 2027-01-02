// Stores records as chores in one Todoist project. A record is a section, and the data is when its
// chores are due and how urgent they are. The save protocol is in src/connector.js.
// Written from https://developer.todoist.com/api/v1/ as of 2027-01-02.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, choresFor, numberOf } from '../../../src/codecs/chores.js';

const API = 'https://api.todoist.com/api/v1/', WEB = 'https://app.todoist.com/app/';
export const PROJECT = "World's Worst Database";
// Todoist's limits for one project, the same on every plan.
const TASKS = 300, SECTIONS = 20;
const PAGE = 200, BATCH = 100; // the most Todoist returns, and accepts, in one request
const LOOKS = 6; // tries at getting the same long list twice
const SETTLE = 3000; // time for another window's new project to show up
const DAY = 86_400; // in seconds

// Everything has to fit in 300 tasks: the cover, every record, and a second copy of the one being saved.
// At worst that is 8 + 249 + 41 = 298. A database that isn't quite full also has room for an old copy that
// could not be deleted and a save that was cut off.
export const LIMITS = {
  recordBytes: 90, // 119 once encrypted, and 41 chores
  totalBytes: 690, // 16 of the smallest records, or 5 of the largest
  dailyBytes: 2048,
};

// The names src/connector.js gives its containers.
const OURS = /^WWDB (writing [0-9a-f]{8} [0-9a-z]{1,10}|cover [0-9a-f]{8}|[0-9a-f]{24}-\d{1,9}-[0-9a-f]{8}-\d{1,5})$/;
const ours = section => OURS.test(section.name), unfinished = section => ours(section) && section.name.startsWith('WWDB writing');
const isCover = section => ours(section) && section.name.startsWith('WWDB cover');
const startOf = section => parseInt(section.name.split(' ')[3], 36); // in seconds
const isOurs = task => numberOf(task.content) > 0 && !task.description && !task.parent_id;

const GONE = [{}]; // one thing that isn't ours, so a project that vanishes while it is being looked at isn't used

export class TodoistBackend extends PieceConnector {
  #project = null;
  url = WEB;
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'todoist'; }
  get title() { return 'Todoist'; }
  get limits() { return LIMITS; }
  link(c) { return `${WEB}section/${c.id}`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }

  // ---------- the project ----------
  async open() {
    this.#project = null; this.url = WEB;
    let found = await this.#projects(), [project] = found;
    if (!project) {
      const made = await this.#add('project_add', { name: PROJECT });
      // Another window may have done the same. Both must pick the same project, and the spare one goes.
      await this.wait(SETTLE);
      found = await this.#projects();
      project = found[0] ?? { id: made };
      if (project.id !== made && found.some(p => p.id === made) && !(await this.#sections(made)).length) await this.#delete('project_delete', [made]);
    }
    this.#use(project);
    // A spare project left by a set-up that was cut off takes one of the few a free account may have. An empty one
    // stays, because another window may be about to use it.
    if (project.used) for (const p of found) if (!p.used && p.sections.length && p.sections.every(s => this.now() / 1000 - startOf(s) > DAY)) await this.#delete('project_delete', [p.id]);
  }
  #use(project) { this.#project = project.id; this.url = `${WEB}project/${project.id}`; }

  // Projects that are safe to use, best first. One that only shares the name is skipped.
  async #projects() {
    const all = await this.#all('projects'), named = all.filter(p => p.name === PROJECT), mine = [];
    // Todoist doesn't say who owns a shared project, and a team's project isn't this user's alone.
    const apart = p => p.is_shared || p.workspace_id;
    for (const p of named.filter(p => !apart(p))) {
      // `used` projects have had a cover or a record, so they may hold the user's data.
      const sections = await this.#sections(p.id), used = sections.some(s => ours(s) && !unfinished(s));
      // One without is only safe if it is empty, or if a set-up was cut short in it.
      // A task in a section that isn't on the list belongs to one that another window made in the meantime.
      const clean = used || (sections.every(unfinished) && !p.description && !all.some(x => x.parent_id === p.id)
        && (await this.#all('tasks', { project_id: p.id }, GONE)).every(t => t.section_id && isOurs(t))
        && (await this.#all('sections/archived', { project_id: p.id }, GONE)).every(ours));
      if (clean) mine.push({ ...p, sections, used });
    }
    const rivals = mine.filter(p => p.used);
    // Each may hold records the other doesn't, so only the user can choose.
    if (rivals.length > 1) throw new WwdbError('conflict', `You have more than one WWDB project in Todoist, perhaps because one was copied. Archive the ones you don't want, then connect again. ${rivals.map(p => `${WEB}project/${p.id}`).join(' ')}`);
    if (!rivals.length) {
      // Starting an empty database now would look as if every record had vanished.
      for (const p of named.filter(apart)) if ((await this.#sections(p.id)).some(ours)) throw new WwdbError('conflict', `Your Todoist has a WWDB project that is shared with other people. Stop sharing it if it is yours, or leave it, then connect again. ${WEB}project/${p.id}`);
      const away = (await this.#all('projects/archived')).find(p => p.name === PROJECT);
      if (away) throw new WwdbError('conflict', `Your WWDB project in Todoist is archived. Unarchive it to keep its records, or delete it to start again. ${WEB}project/${away.id}`);
    }
    const first = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
    return mine.sort((a, b) => b.used - a.used || first(a.created_at ?? '', b.created_at ?? '') || first(a.id, b.id));
  }

  async check(bytes, sections) {
    const full = what => { throw new WwdbError('limit', `The Todoist project has no room for this, because Todoist allows ${what} in a project. Delete a record first.${sections.some(unfinished) ? ' A save that was cut off is taking up room too. It goes away after a day.' : ''}`); };
    if (sections.length >= SECTIONS) full(`${SECTIONS} sections`);
    // One look is enough, because Todoist has the last word, and a busy window must not hold up this one.
    if ((await this.#look('tasks', { project_id: this.#project })).found.length + choresFor(bytes) > TASKS) full(`${TASKS} tasks`);
  }

  // ---------- containers ----------
  // Every section in the project, because the user's own count towards the limit too.
  // Without a cover, this is a set-up, or the database was erased. Another window may then be setting up in a project
  // of its own, which Todoist allows under the same name. Each has to see the other, or both would finish.
  async containers() {
    if (!this.#project) return [];
    let found = await this.#sections(this.#project);
    if (!found.some(isCover)) {
      const others = (await this.#projects()).filter(p => p.id !== this.#project), used = others.find(p => p.used);
      if (used) { this.#use(used); found = used.sections; } else found = [...found, ...others.flatMap(p => p.sections)];
    }
    return found.map(({ id, name }) => ({ id, name }));
  }
  async create(name) { return { id: await this.#add('section_add', { project_id: this.#project, name }), name }; }
  async fill(c, bytes, done) {
    const chores = encode(bytes);
    for (let i = 0; i < chores.length; i += BATCH) {
      const batch = chores.slice(i, i + BATCH);
      await this.#send(batch.map(({ content, due, priority }, n) => ({ type: 'item_add', args: {
        // Without auto_reminder: false, Todoist may send the user a notification for every chore.
        content, due: { date: due }, priority, project_id: this.#project, section_id: c.id, child_order: i + n + 1, auto_reminder: false, auto_parse_labels: false,
      } })));
      done(i + batch.length, chores.length);
    }
  }
  async read(c) {
    const tasks = await this.#all('tasks', { section_id: c.id });
    try {
      // Chores that share a place are told apart by their number. Any other order means one was moved.
      return decode(tasks.sort((a, b) => a.child_order - b.child_order || numberOf(a.content) - numberOf(b.content)).map(fromTask));
    } catch (e) {
      // Todoist doesn't say what it answers for a section that is gone. It must not look like damage.
      const left = await this.containers();
      if (!left.length) throw erased();
      if (!left.some(s => s.id === c.id)) throw new WwdbError('missing', 'Todoist no longer has this section.');
      throw e;
    }
  }
  rename(c, name) { return this.#send([{ type: 'section_update', args: { id: c.id, name } }]); }
  // Deletes the section with its chores, unless the user added something to it.
  async remove(c) {
    const other = (await this.#all('tasks', { section_id: c.id })).find(t => !isOurs(t));
    if (other) throw new WwdbError(this.platform, `The section "${c.name}" also holds something WWDB did not make, "${other.content}", so WWDB did not delete it. Move that task or delete it, then try again.`);
    await this.#delete('section_delete', [c.id]);
  }
  drawn(bytes) { return { chores: encode(bytes) }; }

  // Deletes the whole project, or only WWDB's sections if the user keeps something else in it. Looks at
  // everything first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    const project = this.#project, inside = { project_id: project };
    const tasks = await this.#all('tasks', inside, []), archived = await this.#all('sections/archived', inside, []), projects = await this.#all('projects');
    const sections = await this.#sections(project), mine = new Set(sections.filter(ours).map(s => s.id));
    const other = tasks.find(t => mine.has(t.section_id) && !isOurs(t));
    if (other) throw new WwdbError('conflict', `Nothing was deleted, because one of WWDB's sections holds something WWDB didn't make: "${other.content}". Move that task or delete it, then erase again.`);
    if (sections.some(s => isCover(s) && !containers.some(c => c.id === s.id))) throw new WwdbError('conflict', 'Nothing was deleted, because another window just finished setting up this database. Connect again.');
    // Unfinished sections of other windows, in projects of their own.
    for (const c of containers) if (!sections.some(s => s.id === c.id)) await this.remove(c);
    const shared = tasks.some(t => !mine.has(t.section_id)) || ![...sections, ...archived].every(ours) || projects.some(p => p.parent_id === project || (p.id === project && p.description));
    if (shared) {
      // The covers wait until the rest has gone. Commands after a failed one would still run.
      const [last, first] = [true, false].map(cover => containers.filter(c => isCover(c) === cover).map(c => c.id));
      await this.#delete('section_delete', first);
      await this.#delete('section_delete', last);
    } else await this.#delete('project_delete', [project]);
    this.#project = null;
  }

  // ---------- requests ----------
  detail(body) { return typeof body === 'string' ? body.slice(0, 200) : typeof body?.error === 'string' ? body.error : ''; }
  async #sections(id) { return (await this.#all('sections', { project_id: id }, [])).filter(s => !s.is_archived && !s.is_deleted); }

  // The whole of a list. `absent` is the answer if Todoist says that what it belongs to is gone.
  // If something is deleted while several pages are being read, another item can slip between two of them, so a
  // long list counts only once it comes back the same twice.
  async #all(what, filter, absent) {
    let { found, pages } = await this.#look(what, filter, absent);
    for (let looks = 1; pages > 1; looks++) {
      if (looks === LOOKS) throw new WwdbError(this.platform, 'Your Todoist lists kept changing, so nothing was touched. Try again.');
      const again = await this.#look(what, filter, absent);
      if (sameList(again.found, found)) break;
      ({ found, pages } = again);
    }
    return found;
  }
  async #look(what, filter = {}, absent) {
    const found = [];
    for (let cursor, pages = 1; ; pages++) {
      const page = await this.call(`${API}${what}?${new URLSearchParams({ ...filter, limit: PAGE, ...(cursor && { cursor }) })}`).catch(e => {
        if (e.code !== 'missing') throw e;
        if (absent) return null;
        throw erased();
      });
      if (!page) return { found: absent, pages: 1 };
      if (!Array.isArray(page.results)) throw new WwdbError(this.platform, 'Todoist sent a list that makes no sense.');
      found.push(...page.results);
      if (!(cursor = page.next_cursor)) return { found, pages };
    }
  }

  // Sends commands in one request. Todoist applies them one by one and may refuse some of them, so every answer counts.
  async #send(commands, { missingIsFine = false } = {}) {
    if (!commands.length) return {};
    const sent = commands.map(c => ({ ...c, uuid: newUuid() }));
    const data = await this.call(`${API}sync`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ commands: JSON.stringify(sent) }).toString() });
    for (const { uuid } of sent) {
      const status = data?.sync_status?.[uuid];
      if (status === 'ok') continue;
      const unsure = !status || status.http_code >= 500; // it may have been applied
      const missing = !unsure && (status.http_code === 404 || /NOT_FOUND/.test(status.error_tag));
      if (missing && missingIsFine) continue;
      if (missing) throw erased();
      throw Object.assign(new WwdbError(this.platform, `Todoist refused a change. ${this.detail(status)}`.trim()), { unsure });
    }
    return data.temp_id_mapping ?? {};
  }
  async #add(type, args) {
    const temp_id = newUuid(), id = (await this.#send([{ type, args, temp_id }]))[temp_id];
    if (!id) throw Object.assign(new WwdbError(this.platform, 'Todoist did not say what it made.'), { unsure: true });
    return id;
  }
  #delete(type, ids) { return this.#send(ids.map(id => ({ type, args: { id } })), { missingIsFine: true }); }
}

const erased = () => new WwdbError('conflict', 'This database was changed or erased in another window. Connect again.');
const sameList = (a, b) => { const key = list => JSON.stringify(list.map(x => JSON.stringify(x)).sort()); return key(a) === key(b); };

// Refuses anything that WWDB would not have written.
function fromTask({ content, due, priority, parent_id }) {
  if (parent_id || !due || due.timezone || due.is_recurring) throw new Error('This section holds something WWDB did not make');
  return { content, due: due.date.replace(/\.0+$/, ''), priority }; // the documentation shows dates with and without fractions
}

function newUuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; // a random UUID, version 4
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}
