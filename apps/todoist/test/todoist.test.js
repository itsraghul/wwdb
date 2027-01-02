// Runs against a simulator written from Todoist's documentation, never the real Todoist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TodoistBackend, PROJECT, LIMITS } from '../src/todoist-backend.js';
import { todoistSim } from '../../../sim/todoist.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';
import { choresFor, encode } from '../../../src/codecs/chores.js';
import { inMemory } from '../../../src/usage.js';

const DAY = 86_400_000, FORM = 'application/x-www-form-urlencoded', HOME = 'homeProject22222';
const newSim = options => todoistSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new TodoistBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); s.clock.advance(DAY); return db; };
const ours = s => s.state.projects.filter(p => p.name === PROJECT);
const ownStuff = s => { const ids = new Set(ours(s).map(p => p.id)); return structuredClone([s.state.projects.filter(p => !ids.has(p.id)), s.state.sections.filter(x => !ids.has(x.project_id)), s.state.tasks.filter(t => !ids.has(t.project_id)), s.state.reminders]); };
const records = s => s.state.sections.filter(x => /^WWDB [0-9a-f]{24}-/.test(x.name)), cover = s => s.state.sections.find(x => x.name.startsWith('WWDB cover'));
const choresOf = (s, section) => s.state.tasks.filter(t => t.section_id === section.id).sort((a, b) => a.child_order - b.child_order);
const commandsIn = o => (o?.body ? JSON.parse(new URLSearchParams(o.body).get('commands')) : []);
const writes = s => s.log.filter(r => r.method !== 'GET').length;

// What the person using Todoist does, outside WWDB.
const person = async (s, ...list) => {
  const commands = list.map(([type, args], i) => ({ type, args, uuid: `person ${s.log.length} ${i}`, temp_id: `t${i}` }));
  const data = await (await s.fetch('https://api.todoist.com/api/v1/sync', { method: 'POST', headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': FORM }, body: new URLSearchParams({ commands: JSON.stringify(commands) }) })).json();
  for (const c of commands) assert.equal(data.sync_status[c.uuid], 'ok', JSON.stringify(data));
  return list.map((_, i) => data.temp_id_mapping[`t${i}`]);
};

contract('Todoist', { sim: newSim, make, big: 60, ownStuff });

test('a save is three writes, and makes chores that say nothing and remind nobody', async () => {
  const s = newSim(), sent = [], seen = [], db = await open(s, { onProgress: p => seen.push(p), fetch: (u, o) => { sent.push(...commandsIn(o).map(c => c.type)); return s.fetch(u, o); } });
  const before = writes(s);
  sent.length = 0;
  const { url, chores } = await db.put('k', 'hello');
  const [record] = records(s), tasks = choresOf(s, record);
  assert.equal(writes(s) - before, 3);
  assert.deepEqual(sent, ['section_add', ...chores.map(() => 'item_add'), 'section_update']);
  assert.equal(url, `https://app.todoist.com/app/section/${record.id}`);
  assert.equal(db.url, `https://app.todoist.com/app/project/${ours(s)[0].id}`);
  assert.deepEqual(seen.at(-1), { done: chores.length, total: chores.length });
  assert.equal(chores.length, choresFor('{"k":"k","v":"hello"}'.length + 29));
  assert.deepEqual(tasks.map(t => ({ content: t.content, due: t.due.date.slice(0, 19), priority: t.priority })), chores);
  assert.deepEqual(tasks.map(t => t.child_order), chores.map((_, i) => i + 1));
  for (const t of tasks) assert.deepEqual([t.description, t.labels, t.parent_id, t.due.timezone, t.due.is_recurring], ['', [], null, null, false]);
  assert.deepEqual(s.state.reminders, []);
});

test('the largest record is 41 chores, and a full database always has room for one more copy', async () => {
  const s = newSim(), db = await open(s), empty = JSON.stringify({ k: 'k', v: '' }).length, full = 'x'.repeat(LIMITS.recordBytes - empty);
  await db.put('k', full);
  assert.equal(choresOf(s, records(s)[0]).length, 41);
  assert.equal(await (await open(s)).get('k'), full);
  await assert.rejects(db.put('k', full + 'x'), { code: 'limit' });
  // The worst case: as many records as fit, of every size, next to a second copy of the largest.
  for (let size = '{"k":"a","v":1}'.length + 29; size <= LIMITS.recordBytes + 29; size++) {
    const count = Math.floor(LIMITS.totalBytes / size), rest = LIMITS.totalBytes % size;
    assert.ok(choresFor(20) + count * choresFor(size) + choresFor(rest) + choresFor(LIMITS.recordBytes + 29) <= 300, `${count} records of ${size} bytes`);
    assert.ok(count + 1 + 2 <= 20, 'sections');
  }
  let most = 0;
  const t = newSim(), b = await open(t, { usage: inMemory(), fetch: async (u, o) => { const r = await t.fetch(u, o); most = Math.max(most, t.state.tasks.filter(x => x.project_id === ours(t)[0]?.id).length); return r; } });
  let saved = 0;
  for (; ; saved++) { t.clock.advance(DAY); try { await b.put('k' + saved, 1); } catch (e) { assert.match(e.message, /database is full/); break; } }
  for (let i = 0; i < saved; i++) { t.clock.advance(DAY); await b.put('k' + i, 2); }
  assert.ok(saved >= 13 && most <= 300, `${saved} records, ${most} tasks`);
  assert.equal((await b.list()).length, saved);
});

test('every change to a chore counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const clean = JSON.stringify(s.state), set = (i, change) => t => { Object.assign(t[i], change); };
  const cases = {
    'a minute later': t => { t[5].due.date = t[5].due.date.replace(/:(\d)(\d):/, (_, a, b) => `:${a}${(+b + 1) % 10}:`); },
    'another priority': t => { t[5].priority = t[5].priority % 4 + 1; },
    'no due date': set(5, { due: null }),
    'a whole day': t => { t[5].due.date = t[5].due.date.slice(0, 10); },
    'recurring': t => { t[5].due.is_recurring = true; },
    'a time zone': t => { t[5].due.timezone = 'Europe/Madrid'; },
    'reworded': set(5, { content: 'Buy oat milk' }),
    'a sub-task': t => { t[5].parent_id = t[4].id; },
    'moved': t => { [t[5].child_order, t[6].child_order] = [t[6].child_order, t[5].child_order]; },
    'moved to the end': set(0, { child_order: 1000 }),
    'completed': set(5, { checked: true }),
    'the last completed': t => { t.at(-1).checked = true; },
    'all completed': t => { for (const x of t) x.checked = true; },
    'in another section': t => { t[5].section_id = null; },
    'deleted': t => { s.state.tasks.splice(s.state.tasks.indexOf(t[5]), 1); },
    'copied': t => { s.state.tasks.push({ ...structuredClone(t[5]), id: 'copy' }); },
    "one of the user's own": t => { s.state.tasks.push({ ...structuredClone(t[5]), id: 'own', content: 'Buy bread', child_order: 1000 }); },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    s.state = JSON.parse(clean);
    hurt(choresOf(s, records(s)[0]));
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  // Nothing is lost if Todoist gives them all the same place, writes dates without fractions, or if somebody adds a label.
  s.state = JSON.parse(clean);
  for (const t of choresOf(s, records(s)[0])) { t.child_order = 1; t.due.date = t.due.date.slice(0, 19); t.labels = ['fun']; }
  assert.equal(await db.get('k'), 'v');
});

test("a section with the user's own task or note in it is never deleted", async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const project_id = ours(s)[0].id, [{ id: section_id }] = records(s), count = () => s.state.tasks.filter(t => t.project_id === project_id).length;
  const [bread] = await person(s, ['item_add', { content: 'Buy bread', project_id, section_id }]), before = count();
  await assert.rejects(db.delete('k'), { code: 'todoist', message: /Buy bread/ });
  await assert.rejects(db.erase(), { code: 'conflict', message: /Nothing was deleted.*Buy bread/ });
  assert.equal(count(), before);
  await person(s, ['item_delete', { id: bread }], ['item_update', { id: choresOf(s, records(s)[0])[2].id, description: 'Ask Zoë' }]);
  assert.equal(await db.get('k'), 1, 'a note on a chore changes nothing');
  assert.match((await db.put('k', 2)).warning, /old copy is still there/);
  assert.equal(await db.get('k'), 2);
  assert.ok(s.state.tasks.some(t => t.description === 'Ask Zoë'));
});

test("erasing deletes the project, or only WWDB's sections if the user keeps something else there", async () => {
  const cases = {
    'a task': p => [['item_add', { content: 'Buy bread', project_id: p }]],
    'a section': p => [['section_add', { name: 'Shopping', project_id: p }]],
    'an archived section': async (p, s) => { const [id] = await person(s, ['section_add', { name: 'Shopping', project_id: p }]); return [['section_archive', { id }]]; },
    'a project inside it': p => [['project_add', { name: 'Shed', parent_id: p }]],
    'a description': p => [['project_update', { id: p, description: 'Ideas' }]],
  };
  for (const [what, add] of Object.entries(cases)) {
    const s = newSim(), db = await open(s);
    await db.put('k', 1);
    const { id } = ours(s)[0];
    await person(s, ...await add(id, s));
    const rest = () => structuredClone([s.state.projects, s.state.sections.filter(x => !x.name.startsWith('WWDB')), s.state.tasks.filter(t => !/\(chore \d+\)$/.test(t.content))]), before = rest();
    assert.equal(await (await open(s)).get('k'), 1, `${what} does no harm`);
    await db.erase();
    assert.deepEqual(rest(), before, what);
    assert.ok(!s.state.sections.some(x => x.name.startsWith('WWDB')) && !s.state.tasks.some(t => /\(chore \d+\)$/.test(t.content)), what);
    await open(s); // and a new database goes into a project of its own, never next to the user's things
    assert.equal(ours(s).length, 2, what);
    assert.notEqual(cover(s).project_id, id, what);
  }
  const s = newSim(), before = ownStuff(s), db = await open(s);
  await db.erase();
  assert.deepEqual([ours(s).length, ownStuff(s)], [0, before]);
});

test('a project that is archived, shared or there twice is reported, never replaced by an empty database', async () => {
  const s = newSim(), db = await open(s), refused = async message => {
    const before = writes(s);
    await assert.rejects(make(s).connect('passphrase'), { code: 'conflict', message });
    assert.equal(writes(s), before);
  };
  await db.put('k', 1);
  const [mine] = ours(s);
  mine.is_archived = true;
  await refused(/archived.*project\//);
  await assert.rejects(db.get('k'), { code: 'conflict' });
  mine.is_archived = false; mine.is_shared = true;
  await refused(/shared/);
  mine.is_shared = false;
  // "Duplicate project", with the copy given the old name.
  const copy = { ...structuredClone(mine), id: 'copy' };
  s.state.projects.push(copy);
  for (const x of s.state.sections.filter(x => x.project_id === mine.id)) { s.state.sections.push({ ...x, id: `copy ${x.id}`, project_id: 'copy' }); for (const t of choresOf(s, x)) s.state.tasks.push({ ...structuredClone(t), id: `copy ${t.id}`, project_id: 'copy', section_id: `copy ${x.id}` }); }
  await refused(new RegExp(`more than one.*${mine.id}|${mine.id}.*more than one`));
  copy.is_archived = true;
  assert.equal(await (await open(s)).get('k'), 1);
});

test('a project that only shares the name is never used', async () => {
  const s = newSim();
  const [a, b] = await person(s, ['project_add', { name: PROJECT }], ['project_add', { name: PROJECT, description: 'Ideas' }]);
  await person(s, ['item_add', { content: 'Buy bread', project_id: a }]);
  s.state.projects.push({ ...structuredClone(s.state.projects.find(p => p.id === b)), id: 'hers', description: '', is_shared: true });
  const before = JSON.stringify([a, b, 'hers'].map(id => [s.state.projects.find(p => p.id === id), s.state.tasks.filter(t => t.project_id === id)]));
  const db = await open(s);
  await db.put('k', 1); await db.erase();
  assert.equal(JSON.stringify([a, b, 'hers'].map(id => [s.state.projects.find(p => p.id === id), s.state.tasks.filter(t => t.project_id === id)])), before);
  assert.equal(ours(s).length, 3);
});

test('two windows that set up in two projects at once see each other', async () => {
  for (let slow = 0; slow < 20; slow++) { // the second window gets this many requests of head start
    const s = newSim();
    let n = 0, started = null;
    const b = make(s), a = make(s, { fetch: async (u, o) => { if (n++ === slow) { started = b.connect('passphrase').then(() => 'in', e => e.code); await started; } return s.fetch(u, o); } });
    const first = await a.connect('passphrase').then(() => 'in', e => e.code), done = [first, await (started ?? 'never')];
    assert.ok(done.every(x => ['in', 'conflict', 'never'].includes(x)) && done.includes('in'), `${slow}: ${done}`);
    assert.equal(s.state.sections.filter(x => x.name.startsWith('WWDB cover')).length, 1, `${slow}`);
    const c = await open(s);
    await c.put('k', 1);
    assert.equal(await (await open(s)).get('k'), 1);
  }
});

test('a spare project with an abandoned set-up in it goes away after a day, and nobody else is hindered', async () => {
  const s = newSim();
  const [spare] = await person(s, ['project_add', { name: PROJECT }]);
  await open(s);
  assert.equal(ours(s).length, 1, 'an empty one is used');
  const [other] = await person(s, ['project_add', { name: PROJECT }]), writing = `WWDB writing 0123abcd ${Math.floor(s.clock.now() / 1000).toString(36)}`;
  await person(s, ['section_add', { name: writing, project_id: other }]);
  await make(s).connect('passphrase');
  assert.deepEqual(ours(s).map(p => p.id), [spare, other]);
  s.clock.advance(DAY + 60_000);
  await make(s).connect('passphrase');
  assert.deepEqual(ours(s).map(p => p.id), [spare]);
});

test('a window left open after an erase is told, whatever it does next', async () => {
  const s = newSim(), a = await open(s), stale = await open(s), clash = { code: 'conflict', message: /another window/ };
  const all = async () => { for (const job of [() => stale.get('k'), () => stale.list(), () => stale.put('k', 2), () => stale.delete('k'), () => stale.erase()]) await assert.rejects(job(), clash); };
  await a.put('k', 1); await a.erase();
  await all();
  await a.connect('new passphrase');
  s.clock.advance(DAY);
  await a.put('good', 'kept');
  await all();
  assert.equal(await a.get('good'), 'kept');
});

test("an erase during another window's save is reported, at any point of the save", async () => {
  for (const at of ['section_add', 'item_add', 'section_update']) {
    const s = newSim(), a = await open(s);
    let armed = false;
    const b = await open(s, { fetch: async (u, o) => { if (armed && commandsIn(o)[0]?.type === at) { armed = false; await a.erase(); } return s.fetch(u, o); } });
    armed = true;
    await assert.rejects(b.put('k', 1), { code: 'conflict', message: /another window/ }, at);
    assert.equal(armed, false);
    assert.equal(ours(s).length, 0);
  }
});

test('a record replaced by another window while it is being read is read again', async () => {
  const s = newSim(), a = await open(s);
  await a.put('k', 'old');
  let armed = false;
  const b = await open(s, { fetch: async (u, o) => { if (armed && /tasks\?section_id/.test(u)) { armed = false; await a.put('k', 'new'); } return s.fetch(u, o); } });
  armed = true;
  assert.equal(await b.get('k'), 'new');
  assert.equal(armed, false);
});

test('a list that changes between two pages is read again, and never believed half', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const project_id = ours(s)[0].id, extra = await person(s, ...Array.from({ length: 19 }, (_, i) => ['project_add', { name: `p${i}` }]).slice(0, 4));
  for (let i = 0; i < 30; i++) s.state.projects.push({ ...structuredClone(s.state.projects.find(p => p.id === extra[0])), id: `1${String(i).padStart(3, '0')}`, name: `q${i}` }); // all sorted before ours
  // Somebody deletes a project from the first page each time, for a while.
  let left = 2;
  const meddled = (u, o) => { if (left && /projects\?.*cursor/.test(u)) { left--; s.state.projects.splice(s.state.projects.findIndex(p => /^q/.test(p.name)), 1); } return s.fetch(u, o); };
  assert.equal(await (await open(s, { fetch: meddled })).get('k'), 1);
  assert.equal(left, 0); assert.equal(ours(s).length, 1); assert.equal(ours(s)[0].id, project_id);
  left = Infinity;
  const before = writes(s);
  for (let i = 30; i < 90; i++) s.state.projects.push({ ...structuredClone(s.state.projects.find(p => p.id === extra[0])), id: `1${String(i).padStart(3, '0')}`, name: `q${i}` });
  await assert.rejects(make(s, { fetch: meddled }).connect('passphrase'), /kept changing/);
  assert.equal(writes(s), before);
});

test('a busy window does not hold up a save in this one', async () => {
  const s = newSim(), db = await open(s), other = await open(s);
  for (const k of ['a', 'b', 'c']) await db.put(k, 1);
  let n = 0, busy = false;
  const mine = await open(s, { fetch: async (u, o) => { // every look at the project's chores finds others
    if (!busy && /tasks\?project_id.*cursor/.test(u)) { busy = true; await other.put('a', n++); busy = false; }
    return s.fetch(u, o);
  } });
  await mine.put('d', 2);
  assert.ok(n > 0);
  assert.equal(await mine.get('d'), 2);
});

test("another window's spare project can vanish while this one sets up", async () => {
  for (const at of [/^sections\?/, /^tasks\?project_id/, /^sections\/archived/]) {
    const s = newSim(), [first, spare] = await person(s, ['project_add', { name: PROJECT }], ['project_add', { name: PROJECT }]);
    let gone = false;
    const db = await open(s, { fetch: async (u, o) => {
      if (!gone && u.includes(`=${spare}`) && at.test(String(u).split('/v1/')[1])) { gone = true; await person(s, ['project_delete', { id: spare }]); }
      return s.fetch(u, o);
    } });
    assert.ok(gone, String(at));
    await db.put('k', 1);
    assert.deepEqual(ours(s).map(p => p.id), [first]);
  }
});

test('a full project stops a save before anything is written', async () => {
  const s = newSim(), db = await open(s), { id: project_id } = ours(s)[0];
  await db.put('k', 1);
  const fill = Array.from({ length: 17 }, (_, i) => ['section_add', { name: `s${i}`, project_id }]);
  await person(s, ...fill);
  await db.put('k', 2); // the 20th section is the copy
  await person(s, ['section_add', { name: 's17', project_id }]);
  let before = writes(s);
  await assert.rejects(db.put('k', 3), { code: 'limit', message: /20 sections/ });
  assert.equal(writes(s), before);
  s.state.sections = s.state.sections.filter(x => !/^s\d/.test(x.name));
  const room = 300 - s.state.tasks.filter(t => t.project_id === project_id).length - choresFor('{"k":"k","v":1}'.length + 29);
  const more = Array.from({ length: room }, (_, i) => ['item_add', { content: `x${i}`, project_id }]);
  for (let i = 0; i < room; i += 100) await person(s, ...more.slice(i, i + 100));
  await db.put('k', 4);
  await person(s, ['item_add', { content: 'the last straw', project_id }], ['section_add', { name: `WWDB writing 0123abcd ${Math.floor(s.clock.now() / 1000).toString(36)}`, project_id }]);
  before = writes(s);
  await assert.rejects(db.put('k', 5), { code: 'limit', message: /300 tasks.*cut off.*after a day/ });
  assert.equal(writes(s), before);
  assert.equal(await db.get('k'), 4);
});

// Changes what Todoist answers to commands of one type.
const rewrite = (s, type, change) => async (u, o) => {
  const r = await s.fetch(u, o), commands = commandsIn(o);
  if (commands[0]?.type !== type) return r;
  const data = await r.json();
  change(data, commands);
  return Response.json(data);
};

test('a command that Todoist refuses or forgets to answer is never taken for done', async () => {
  const no = (http_code, more) => ({ error: 'No thanks', error_code: 1, error_tag: 'X', http_code, ...more });
  const put = async (type, change) => {
    const s = newSim();
    let live = s.fetch;
    const db = await open(s, { fetch: (u, o) => live(u, o) });
    await db.put('k', 1);
    live = rewrite(s, type, change);
    const e = await db.put('k', 2).then(() => null, e => e);
    live = s.fetch;
    return { e, s, value: await db.get('k') };
  };
  // One of the chores refused, although the others were added.
  let r = await put('item_add', (data, commands) => { data.sync_status[commands[3].uuid] = no(400); });
  assert.deepEqual([r.e.code, r.value, records(r.s).length, r.s.state.sections.length], ['todoist', 1, 1, 3]);
  assert.match(r.e.message, /^Nothing was saved.*No thanks/);
  r = await put('section_update', (data, commands) => { data.sync_status[commands[0].uuid] = { error_code: 1, error: 'No thanks' }; });
  assert.match(r.e.message, /^Nothing was saved/);
  for (const change of [data => { data.sync_status = {}; }, data => { delete data.sync_status; }, (data, commands) => { data.sync_status[commands[0].uuid] = no(500); }]) {
    r = await put('section_update', change);
    assert.match(r.e.message, /may not have gone through/);
  }
  r = await put('section_add', data => { data.temp_id_mapping = {}; });
  assert.match(r.e.message, /^Nothing was saved.*what it made/);
  r = await put('item_add', (data, commands) => { data.sync_status[commands[0].uuid] = no(404, { error_tag: 'SECTION_NOT_FOUND' }); });
  assert.equal(r.e.code, 'conflict');
});

test('if Todoist changes a due time, nothing is saved', async () => {
  const s = newSim();
  let changing = false;
  const db = await open(s, { fetch: async (u, o) => {
    const r = await s.fetch(u, o);
    // What a server might do to a time in the hour that daylight saving skips.
    if (changing && commandsIn(o)[0]?.type === 'item_add') { const t = s.state.tasks.at(-1); t.due.date = t.due.date.replace(/T(\d\d)/, (_, h) => `T${String((+h + 1) % 24).padStart(2, '0')}`); }
    return r;
  } });
  await db.put('k', 1);
  changing = true;
  await assert.rejects(db.put('k', 2), { code: 'todoist', message: /Nothing was saved.*same pieces/ });
  assert.equal(await db.get('k'), 1);
});

test('the token stays in a header, and the browser is never asked to send another one', async () => {
  const s = newSim(), sent = [], db = await open(s, { fetch: (u, o) => { sent.push([String(u), o.body ?? '', o.headers]); return s.fetch(u, o); } });
  await db.put('k', 1); await db.get('k'); await db.delete('k'); await db.erase();
  assert.ok(sent.length > 20);
  for (const [address, body, headers] of sent) {
    assert.ok(address.startsWith('https://api.todoist.com/api/v1/') && !/sim-token/.test(address + body), address);
    assert.deepEqual(headers, { Authorization: 'Bearer sim-token', ...(body && { 'Content-Type': FORM }) });
  }
  const uuids = sent.flatMap(([, body]) => commandsIn({ body })).map(c => c.uuid);
  assert.equal(new Set(uuids).size, uuids.length);
  assert.ok(uuids.every(u => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u)));
});

test('too many requests are waited out, and an ended login is reported', async () => {
  const s = newSim(), waits = [], db = await open(s, { onWait: ms => waits.push(ms) });
  s.fail(429);
  await db.put('k', 1);
  assert.deepEqual(waits, [60_000]);
  s.fail(...Array(3).fill(429));
  await assert.rejects(db.get('k'), { code: 'limit' });
  s.revoked = true;
  await assert.rejects(db.list(), { code: 'auth' });
  s.revoked = false;
  assert.deepEqual(encode([]).length, 1);
  assert.equal(await db.get('k'), 1);
  assert.ok(s.state.projects.some(p => p.id === HOME));
});
