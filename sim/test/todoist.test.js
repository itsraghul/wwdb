// Tests for the Todoist simulator itself, against the facts in docs/apis/todoist.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { todoistSim } from '../todoist.js';
import { virtualClock } from '../kit.js';

const API = 'https://api.todoist.com/api/v1/', FORM = 'application/x-www-form-urlencoded', DUE = { date: '2031-03-14T03:47:00' };
let made = 0;

function setup(options = {}) {
  const clock = virtualClock(), sim = todoistSim({ clock, ...options });
  const call = async (method, path, body, headers = {}) => {
    const r = await sim.fetch(API + path, { method, headers: { Authorization: `Bearer ${sim.token}`, ...(body !== undefined && { 'Content-Type': FORM }), ...headers }, body });
    return { status: r.status, data: await r.json(), headers: r.headers };
  };
  const post = (commands, headers) => call('POST', 'sync', new URLSearchParams({ commands: JSON.stringify(commands) }).toString(), headers);
  const command = (type, args, temp_id) => ({ type, args, uuid: `u${++made}`, ...(temp_id && { temp_id }) });
  // Sends [type, args, temp_id] lists. Returns each answer in order, and the new ids.
  const send = async (...list) => {
    const commands = list.map(c => command(...c)), { status, data } = await post(commands);
    assert.equal(status, 200, JSON.stringify(data));
    return { answers: commands.map(c => data.sync_status[c.uuid]), ids: data.temp_id_mapping, data };
  };
  const ok = async (...list) => { const r = await send(...list); assert.deepEqual(r.answers, list.map(() => 'ok')); return r.ids; };
  const list = async (path, filter = {}) => {
    const results = [], sizes = [];
    for (let cursor; ;) {
      const { status, data } = await call('GET', `${path}?${new URLSearchParams({ ...filter, ...(cursor && { cursor }) })}`);
      assert.equal(status, 200, JSON.stringify(data));
      results.push(...data.results); sizes.push(data.results.length);
      if (!(cursor = data.next_cursor)) return { results, sizes };
    }
  };
  const project = async (...sections) => {
    const ids = await ok(['project_add', { name: 'Chores' }, 'p'], ...sections.map((name, i) => ['section_add', { name, project_id: 'p' }, `s${i}`]));
    return { id: ids.p, sections: sections.map((_, i) => ids[`s${i}`]) };
  };
  return { sim, clock, call, post, command, send, ok, list, project };
}

test('a project, a section and a task can be made in one request, renamed, read and deleted', async () => {
  const { sim, ok, list } = setup();
  const { p, s, t } = await ok(['project_add', { name: 'Chores' }, 'p'], ['section_add', { name: 'Today', project_id: 'p' }, 's'], ['item_add', { content: 'Buy milk', project_id: 'p', section_id: 's', due: DUE, priority: 4, child_order: 7, auto_reminder: false }, 't']);
  const [task] = (await list('tasks', { section_id: s })).results;
  assert.deepEqual([task.id, task.project_id, task.section_id, task.content, task.priority, task.child_order], [t, p, s, 'Buy milk', 4, 7]);
  assert.deepEqual(task.due, { date: '2031-03-14T03:47:00.000000', timezone: null, string: '2031-03-14 03:47', lang: 'en', is_recurring: false });
  await ok(['section_update', { id: s, name: 'Later' }]);
  assert.deepEqual((await list('sections', { project_id: p })).results.map(x => x.name), ['Later']);
  assert.deepEqual(sim.view().find(v => v.id === s), { id: s, name: 'Later', kind: 'section', items: ['Buy milk, 2031-03-14 03:47, p1'] });
  await ok(['section_delete', { id: s }]);
  assert.deepEqual((await list('tasks', { project_id: p })).results, []);
  await ok(['project_delete', { id: p }]);
  assert.deepEqual((await list('projects')).results.map(x => x.name).sort(), ['Home', 'Inbox']);
});

test('a batch is not all or nothing: later commands run after one failed', async () => {
  const { send, project, list } = setup(), { id, sections: [s] } = await project('One');
  const { answers, data } = await send(['item_add', { content: 'a', section_id: s }], ['item_add', { content: 'b', section_id: s, priority: 5 }], ['section_delete', { id: 'nope' }], ['item_add', { content: 'c', section_id: s }]);
  assert.deepEqual(answers.map(a => a.http_code ?? a), ['ok', 400, 404, 'ok']);
  assert.deepEqual(Object.keys(answers[1]).sort(), ['error', 'error_code', 'error_extra', 'error_tag', 'http_code']);
  assert.deepEqual([answers[1].error_tag, answers[1].error_extra.argument], ['INVALID_ARGUMENT_VALUE', 'priority']);
  assert.equal(data.full_sync, false);
  assert.deepEqual((await list('tasks', { project_id: id })).results.map(t => t.content).sort(), ['a', 'c']);
});

test('more than 100 commands, or one without a uuid, and nothing runs', async () => {
  const { sim, post, command } = setup(), before = JSON.stringify(sim.state), add = () => command('project_add', { name: 'x' });
  assert.equal((await post(Array.from({ length: 101 }, add))).status, 400);
  const { uuid, ...bare } = add(), twice = add();
  for (const commands of [[add(), bare], [twice, twice], [], {}]) assert.equal((await post(commands)).status, 400);
  assert.equal(JSON.stringify(sim.state), before);
});

test('a repeated uuid is answered with ok, and not done again', async () => {
  const { clock, post, command, list } = setup(), add = command('project_add', { name: 'Once' }, 't');
  assert.ok((await post([add])).data.temp_id_mapping.t);
  assert.deepEqual((({ sync_status, temp_id_mapping }) => ({ sync_status, temp_id_mapping }))((await post([add])).data), { sync_status: { [add.uuid]: 'ok' }, temp_id_mapping: {} });
  assert.equal((await list('projects')).results.filter(p => p.name === 'Once').length, 1);
  const broken = command('project_add', {});
  for (let i = 0; i < 2; i++) assert.equal((await post([broken])).data.sync_status[broken.uuid].http_code, 400, 'a failed one runs again');
  clock.advance(15 * 86_400_000);
  await post([add]);
  assert.equal((await list('projects')).results.filter(p => p.name === 'Once').length, 2);
});

test('due dates are checked', async () => {
  const { send, ok, project, list } = setup(), { sections: [s] } = await project('One'), add = due => ['item_add', { content: 'x', section_id: s, due, auto_reminder: false }];
  for (const due of [{ date: '2031-02-30T10:00:00' }, { date: '2031-03-14T24:00:00' }, { date: '2031-03-14T10:00' }, { date: '2031-03-14T10:00:00Z' }, { date: '14 March' }, { string: 'tomorrow at 12' }, {}, { ...DUE, timezone: 'Europe/Madrid' }, { ...DUE, is_recurring: true }, { ...DUE, time: 1 }, '2031-03-14']) {
    const { answers: [a] } = await send(add(due));
    assert.equal(a.http_code, 400, JSON.stringify(due));
  }
  await ok(add({ date: '2031-03-14T10:00:00.000000' }), add({ date: '2031-03-14' }), add(null));
  assert.deepEqual((await list('tasks', { section_id: s })).results.map(t => t.due?.date ?? null).sort(), ['2031-03-14', '2031-03-14T10:00:00.000000', null]);
});

test('a task with a time gets a reminder unless auto_reminder is false', async () => {
  const { sim, ok, project } = setup(), { sections: [s] } = await project('One'), add = more => ['item_add', { content: 'x', section_id: s, ...more }, 't'];
  await ok(add({ due: DUE, auto_reminder: false })); await ok(add({ due: { date: '2031-03-14' } })); await ok(add({}));
  assert.equal(sim.state.reminders.length, 0);
  const { t } = await ok(add({ due: DUE }));
  assert.deepEqual(sim.state.reminders.map(r => r.item_id), [t]);
  await ok(['item_delete', { id: t }]);
  assert.equal(sim.state.reminders.length, 0);
});

test('a project holds 300 open tasks and 20 sections, and completed or archived ones make room', async () => {
  const { send, ok, project, list } = setup(), { id, sections } = await project(...Array.from({ length: 20 }, (_, i) => `s${i}`)), add = (n, section_id) => ['item_add', { content: `x${n}`, section_id }, `t${n}`];
  assert.match((await send(['section_add', { name: 'one more', project_id: id }])).answers[0].error_tag, /SECTIONS_LIMIT/);
  let ids;
  for (let i = 0; i < 3; i++) ids = await ok(...Array.from({ length: 100 }, (_, n) => add(n, sections[i])));
  assert.match((await send(add(0, sections[0]))).answers[0].error_tag, /ITEMS_LIMIT/);
  await ok(['item_complete', { id: ids.t1 }], add(0, sections[0]), ['section_archive', { id: sections[2] }], ['section_add', { name: 'one more', project_id: id }], ...Array.from({ length: 50 }, (_, n) => add(n, sections[0])));
  const { results } = await list('tasks', { project_id: id });
  assert.equal(results.length, 251);
  assert.ok(!results.some(t => t.id === ids.t1 || t.section_id === sections[2]));
  assert.equal((await list('sections', { project_id: id })).results.length, 20);
  assert.deepEqual((await list('sections/archived', { project_id: id })).results.map(s => s.id), [sections[2]]);
});

test('five projects and a couple more', async () => {
  const { send, ok } = setup(), add = ['project_add', { name: 'x' }, 'p'];
  const { p } = await ok(add); // the user has one already
  await ok(...Array.from({ length: 5 }, (_, i) => ['project_add', { name: `x${i}` }]));
  assert.match((await send(add)).answers[0].error_tag, /PROJECTS_LIMIT/);
  await ok(['project_archive', { id: p }], add);
  assert.match((await send(['project_unarchive', { id: p }])).answers[0].error_tag, /PROJECTS_LIMIT/);
});

test('archived projects and sections disappear from the lists with their tasks', async () => {
  const { call, ok, project, list, send } = setup(), { id, sections: [s] } = await project('One');
  await ok(['item_add', { content: 'x', section_id: s }], ['project_archive', { id }]);
  assert.ok(!(await list('projects')).results.some(p => p.id === id));
  assert.deepEqual((await list('projects/archived')).results.map(p => p.id), [id]);
  assert.deepEqual([(await list('sections', { project_id: id })).results, (await list('tasks', { section_id: s })).results], [[], []]);
  assert.equal((await send(['item_add', { content: 'x', section_id: s }])).answers[0].http_code, 403);
  await ok(['project_delete', { id }]);
  for (const what of ['sections', 'sections/archived', 'tasks']) assert.equal((await call('GET', `${what}?project_id=${id}`)).status, 404, what);
  assert.deepEqual((await list('tasks', { section_id: s })).results, [], 'a section that is gone is not reported');
  assert.equal((await send(['item_add', { content: 'x', section_id: s }])).answers[0].http_code, 404);
});

test('long lists come in pages that can be short, and skip one if something is deleted meanwhile', async () => {
  const { call, ok, project, list } = setup(), { sections: [s] } = await project('One');
  await ok(...Array.from({ length: 50 }, (_, i) => ['item_add', { content: `x${i}`, section_id: s }]));
  assert.deepEqual((await list('tasks', { section_id: s, limit: 200 })).sizes, [25, 25]);
  assert.deepEqual((await list('tasks', { section_id: s, limit: 20 })).sizes, [20, 20, 10]);
  const first = (await call('GET', `tasks?section_id=${s}&limit=200`)).data;
  await ok(['item_delete', { id: first.results[0].id }]);
  const second = (await call('GET', `tasks?section_id=${s}&limit=200&cursor=${encodeURIComponent(first.next_cursor)}`)).data;
  assert.equal(second.results.length, 24); // 49 are left, and nobody was shown one of them
  for (const q of ['limit=0', 'limit=201', 'limit=x', 'cursor=x', `section_id=${s}&limit=5&cursor=${encodeURIComponent(first.next_cursor)}`, 'colour=red', 'limit=5&limit=6']) assert.equal((await call('GET', `tasks?${q}`)).status, 400, q);
});

test('unknown commands, fields, words and addresses are refused', async () => {
  const { sim, call, send, post, command, project } = setup(), { id, sections: [s] } = await project('One'), before = JSON.stringify(sim.state);
  const wrong = [['item_fly', { id: s }], ['item_add', { content: 'x', colour: 'red' }], ['item_add', { content: ' ' }], ['item_add', { content: 'x'.repeat(501) }], ['item_add', { content: 'x', section_id: 5 }],
    ['item_add', { content: 'x', child_order: 1.5 }], ['item_add', { content: 'x', auto_reminder: 'no' }], ['item_add', {}], ['section_update', { name: 'x' }], ['section_add', { name: 'x', project_id: 'nope' }],
    ['item_add', { content: 'x', section_id: s, project_id: 'homeProject22222' }], ['project_delete', { id: 'inboxProject2222' }], ['section_add', undefined]];
  for (const c of wrong) { const { answers: [a] } = await send(c); assert.ok(a.http_code >= 400 && a.http_code < 500, JSON.stringify([c, a])); }
  assert.equal((await post([command('project_add', { name: 'x' })], { 'Content-Type': 'application/json' })).status, 400);
  assert.equal((await call('POST', 'sync', 'sync_token=*')).status, 400);
  for (const [method, path] of [['GET', 'nope'], ['GET', 'sync'], ['DELETE', `sections/${s}`], ['POST', 'tasks']]) assert.equal((await call(method, path)).status, 404, path);
  assert.equal((await call('GET', `sections?project_id=${id}`)).status, 200);
  await assert.rejects(call('GET', 'projects', undefined, { 'X-Request-Id': '1' }), TypeError);
  assert.equal(JSON.stringify(sim.state), before);
});

test('a login, a limit of 1,000 requests and injected trouble look like Todoist', async () => {
  const { sim, clock, call } = setup({ limits: { requests: 3 } });
  const wrong = await call('GET', 'projects', undefined, { Authorization: 'Bearer wrong' });
  assert.deepEqual([wrong.status, wrong.data.error_tag], [401, 'AUTH_INVALID_TOKEN']);
  for (let i = 0; i < 3; i++) assert.equal((await call('GET', 'projects')).status, 200);
  const slow = await call('GET', 'projects');
  assert.deepEqual([slow.status, slow.headers.get('retry-after'), slow.data.error_extra.retry_after], [429, '60', 60]);
  clock.advance(15 * 60_000);
  sim.fail(429, 500, 'drop');
  assert.deepEqual([(await call('GET', 'projects')).status, (await call('GET', 'projects')).status], [429, 500]);
  await assert.rejects(call('GET', 'projects'), TypeError);
  assert.equal((await call('GET', 'projects')).status, 200);
  sim.revoked = true;
  assert.equal((await call('GET', 'projects')).status, 401);
});

test('pieces can be damaged the way a person would', async () => {
  const { sim, ok, project } = setup(), { sections: [s] } = await project('One');
  assert.equal(sim.tamper('edit', s), false, 'nothing to damage yet');
  await ok(...['a', 'b', 'c'].map(content => ['item_add', { content, section_id: s }]));
  const items = () => sim.view().find(v => v.id === s).items;
  assert.ok(sim.tamper('move', s)); assert.deepEqual(items(), ['b', 'a', 'c']);
  assert.ok(sim.tamper('edit', s)); assert.deepEqual(items(), ['b', 'a, p3', 'c']);
  assert.ok(sim.tamper('remove', s)); assert.deepEqual(items(), ['b', 'c']);
});
