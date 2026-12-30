// Tests for the Google Forms simulator itself, against the facts in docs/apis/forms.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { formsSim } from '../forms.js';
import { virtualClock } from '../kit.js';

const FORMS = 'https://forms.googleapis.com/v1/forms', DRIVE = 'https://www.googleapis.com/drive/v3/files';
const QUIZ = { updateSettings: { settings: { quizSettings: { isQuiz: true } }, updateMask: 'quizSettings.isQuiz' } };
const NO_QUIZ = { updateSettings: { settings: { quizSettings: { isQuiz: false } }, updateMask: 'quizSettings.isQuiz' } };
const ask = (index, right = ['Yes'], more = {}) => ({ createItem: { location: { index }, item: {
  title: `Question ${index}`, questionItem: { question: {
    ...(right && { grading: { pointValue: 1, correctAnswers: { answers: right.map(value => ({ value })) } } }),
    choiceQuestion: { type: 'CHECKBOX', options: ['Yes', 'No', 'Maybe'].map(value => ({ value })) }, ...more,
  } },
} } });

function setup(options = {}) {
  const clock = virtualClock(), sim = formsSim({ clock, ...options });
  const call = async (method, url, body, headers = {}) => {
    const r = await sim.fetch(url, { method, headers: { Authorization: `Bearer ${sim.token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: text ? JSON.parse(text) : null };
  };
  const create = async (documentTitle = 'My file', query = '?unpublished=true') => (await call('POST', FORMS + query, { info: { title: 'My quiz', documentTitle } })).data;
  const batch = (id, ...requests) => call('POST', `${FORMS}/${id}:batchUpdate`, { requests });
  const list = async (params = {}) => {
    const files = [], sizes = [];
    for (let pageToken; ;) {
      const { status, data } = await call('GET', `${DRIVE}?${new URLSearchParams({ ...params, ...(pageToken && { pageToken }) })}`);
      assert.equal(status, 200, JSON.stringify(data));
      files.push(...data.files); sizes.push(data.files.length);
      if (!(pageToken = data.nextPageToken)) return { files, sizes };
    }
  };
  const get = async id => (await call('GET', `${FORMS}/${id}`)).data;
  const refused = (r, status, pattern = /./) => { assert.equal(r.status, status, JSON.stringify(r.data)); assert.equal(r.data.error.code, status); assert.match(JSON.stringify(r.data), pattern); };
  return { sim, clock, call, create, batch, list, get, refused };
}

test('a quiz can be made in one batch, renamed, read and put in the bin', async () => {
  const { sim, call, create, batch, get, list } = setup(), { formId: id, info } = await create();
  assert.deepEqual(info, { title: 'My quiz', documentTitle: 'My file' });
  const { status, data } = await batch(id, QUIZ, ask(0), ask(1, ['No', 'Maybe']));
  assert.equal(status, 200);
  assert.deepEqual(data.replies.map(r => Object.keys(r)), [[], ['createItem'], ['createItem']]);
  assert.deepEqual((await call('PATCH', `${DRIVE}/${id}?fields=id,name`, { name: 'Renamed' })).data, { id, name: 'Renamed' });
  const form = await get(id);
  assert.deepEqual(form.info, { title: 'My quiz', documentTitle: 'Renamed' });
  assert.equal(form.settings.quizSettings.isQuiz, true);
  assert.deepEqual(sim.view(), [{ id, name: 'Renamed', kind: 'form', items: ['Question 0 [x] Yes [ ] No [ ] Maybe', 'Question 1 [ ] Yes [x] No [x] Maybe'] }]);
  await call('PATCH', `${DRIVE}/${id}`, { trashed: true });
  assert.deepEqual(sim.view(), []);
  assert.deepEqual((await list({ q: "mimeType = 'application/vnd.google-apps.form' and trashed = false" })).files, []);
  assert.deepEqual((await list({ q: "mimeType = 'application/vnd.google-apps.form'" })).files.map(f => f.id), [id], 'without trashed = false, the bin is listed too');
  assert.equal((await get(id)).formId, id);
  assert.equal((await call('DELETE', `${DRIVE}/${id}`)).status, 204);
  assert.equal((await call('GET', `${FORMS}/${id}`)).status, 404);
});

test('create copies titles only', async () => {
  const { call, refused, list } = setup();
  refused(await call('POST', FORMS, { info: { title: 'x', description: 'y' } }), 400);
  refused(await call('POST', FORMS, { info: { title: 'x' }, items: [] }), 400);
  refused(await call('POST', FORMS, { info: { title: 'x' }, settings: {} }), 400);
  refused(await call('POST', FORMS, { info: { documentTitle: 'x' } }), 400);
  assert.equal((await list()).files.length, 1, 'only the spreadsheet');
});

test('a form is open to responses unless it is made unpublished', async () => {
  const { call, create, refused } = setup();
  assert.deepEqual((await create('a')).publishSettings, { publishState: {} });
  const { formId: id, publishSettings } = await create('b', '');
  assert.deepEqual(publishSettings, { publishState: { isPublished: true, isAcceptingResponses: true } });
  const set = publishState => call('POST', `${FORMS}/${id}:setPublishSettings`, { publishSettings: { publishState } });
  refused(await set({ isPublished: false, isAcceptingResponses: true }), 400);
  refused(await set({ isPublished: false }), 400);
  assert.deepEqual((await set({ isPublished: false, isAcceptingResponses: false })).data, { formId: id, publishSettings: { publishState: {} } });
});

test('a batch applies fully or not at all, one step at a time', async () => {
  const { create, batch, get, refused } = setup(), { formId: id } = await create();
  refused(await batch(id, QUIZ, ask(1), ask(0)), 400, /index 1/);
  refused(await batch(id, ask(0), QUIZ), 400, /quiz/); // grading before the quiz setting
  refused(await batch(id, QUIZ, ask(0), ask(1, ['Perhaps'])), 400);
  const form = await get(id);
  assert.equal(form.items, undefined); assert.equal(form.settings.quizSettings, undefined);
  assert.equal((await batch(id, QUIZ, ask(0), ask(0, ['No']))).status, 200);
  assert.deepEqual((await get(id)).items.map(i => i.questionItem.question.grading.correctAnswers.answers[0].value), ['No', 'Yes'], 'index 0 pushes the others down');
});

test('a stale revision is refused', async () => {
  const { call, create, refused, get } = setup(), { formId: id, revisionId } = await create();
  const write = requiredRevisionId => call('POST', `${FORMS}/${id}:batchUpdate`, { requests: [QUIZ], writeControl: { requiredRevisionId } });
  const { data } = await write(revisionId);
  assert.equal((await get(id)).revisionId, data.writeControl.requiredRevisionId);
  refused(await write(revisionId), 400, /revision/);
});

test('the name in Drive cannot be changed by a batch', async () => {
  const { create, batch, refused, get } = setup(), { formId: id } = await create();
  refused(await batch(id, { updateFormInfo: { info: { documentTitle: 'x' }, updateMask: 'documentTitle' } }), 400);
  assert.equal((await batch(id, { updateFormInfo: { info: { title: 'New' }, updateMask: 'title' } })).status, 200);
  assert.deepEqual((await get(id)).info, { title: 'New', documentTitle: 'My file' });
});

test('turning quiz mode off deletes all grading, and turning it on does not bring it back', async () => {
  const { create, batch, get } = setup(), { formId: id } = await create();
  await batch(id, QUIZ, ask(0));
  await batch(id, NO_QUIZ); await batch(id, QUIZ);
  assert.equal((await get(id)).items[0].questionItem.question.grading, undefined);
});

test('answers and options are checked', async () => {
  const { create, batch, get, refused } = setup(), { formId: id } = await create();
  await batch(id, QUIZ);
  const options = (...values) => ({ choiceQuestion: { type: 'CHECKBOX', options: values.map(value => ({ value })) } });
  refused(await batch(id, ask(0, [])), 400, /at least one/);
  refused(await batch(id, ask(0, ['Yes', 'Yes'])), 400);
  for (const bad of [options('Yes', 'yes '), options('Yes', ''), options('Yes', ' '), options('Yes', 'No\nway'), options()]) refused(await batch(id, ask(0, ['Yes'], bad)), 400);
  const points = pointValue => ({ grading: { pointValue, correctAnswers: { answers: [{ value: 'Yes' }] } } });
  for (const bad of [-1, 1.5, 2 ** 31]) refused(await batch(id, ask(0, null, points(bad))), 400);
  assert.equal((await batch(id, ask(0, null, points(0)), ask(1, ['Yes', 'Maybe', 'No']), ask(2, null))).status, 200);
  const [zero, all, none] = (await get(id)).items.map(i => i.questionItem.question.grading);
  assert.equal('pointValue' in zero, false, 'a zero is left out');
  assert.deepEqual(all.correctAnswers.answers.map(a => a.value), ['Yes', 'No', 'Maybe'], 'not the order they were sent in');
  assert.equal(none, undefined);
});

test('a form holds 300 items and 2,000 options', async () => {
  const { create, batch, refused } = setup(), many = n => Array.from({ length: n }, (_, i) => ask(i));
  const { formId: a } = await create();
  assert.equal((await batch(a, QUIZ, ...many(300))).status, 200);
  refused(await batch(a, ask(0)), 400, /300/);
  const { formId: b } = await create(), wide = Array.from({ length: 201 }, (_, i) => ask(i, ['0'], { choiceQuestion: { type: 'CHECKBOX', options: Array.from({ length: 10 }, (_, n) => ({ value: String(n) })) } }));
  refused(await batch(b, QUIZ, ...wide), 400, /2000/);
  assert.equal((await batch(b, QUIZ, ...wide.slice(1).map((r, i) => ({ createItem: { ...r.createItem, location: { index: i } } })))).status, 200);
});

test('the app sees its own forms and spreadsheets, and nothing the user made', async () => {
  const { sim, call, create, list, refused } = setup(), { formId: id } = await create(), before = JSON.stringify(sim.state.files[0]);
  assert.deepEqual((await list()).files.map(f => f.id).sort(), [id, 'wwdbSpreadsheet'].sort());
  assert.deepEqual((await list({ q: "appProperties has { key='wwdb' and value='1' } and trashed = false" })).files.map(f => f.id), ['wwdbSpreadsheet']);
  refused(await call('GET', `${FORMS}/myOwnPubQuiz`), 404); refused(await call('GET', `${FORMS}/wwdbSpreadsheet`), 404);
  refused(await call('PATCH', `${DRIVE}/myOwnPubQuiz`, { trashed: true }), 404, /notFound/);
  refused(await call('DELETE', `${DRIVE}/myOwnPubQuiz`), 404, /notFound/);
  assert.equal(JSON.stringify(sim.state.files[0]), before);
});

test('lists come in pages that may be short or empty', async () => {
  const { sim, call, create, list, refused } = setup();
  for (let i = 0; i < 9; i++) await create(`f${i}`);
  const q = "mimeType = 'application/vnd.google-apps.form' and 'me' in owners and trashed = false";
  const { files, sizes } = await list({ q, pageSize: '4' });
  assert.deepEqual(sizes, [4, 0, 4, 1]);
  assert.equal(new Set(files.map(f => f.id)).size, 9);
  sim.state.files.at(-1).ownedByMe = false;
  assert.equal((await list({ q })).files.length, 8);
  const { nextPageToken } = (await call('GET', `${DRIVE}?pageSize=4`)).data;
  refused(await call('GET', `${DRIVE}?${new URLSearchParams({ pageSize: 5, pageToken: nextPageToken })}`), 400);
  refused(await call('GET', `${DRIVE}?pageSize=0`), 400); refused(await call('GET', `${DRIVE}?q=nonsense`), 400);
  assert.deepEqual(Object.keys((await call('GET', `${DRIVE}?fields=files(id)`)).data), ['files']);
  refused(await call('GET', `${DRIVE}?fields=files(size)`), 400);
});

test('a login, a permission and an address are checked', async () => {
  const { sim, call, refused } = setup(), info = { info: { title: 'x' } };
  refused(await call('GET', DRIVE, undefined, { Authorization: 'Bearer wrong' }), 401, /authError/);
  refused(await call('POST', FORMS, info, { Authorization: 'Bearer wrong' }), 401, /UNAUTHENTICATED/);
  sim.scopes = [];
  refused(await call('GET', DRIVE), 403, /insufficientPermissions/);
  refused(await call('POST', FORMS, info), 403, /ACCESS_TOKEN_SCOPE_INSUFFICIENT/);
  sim.scopes = ['https://www.googleapis.com/auth/drive.file']; sim.revoked = true;
  refused(await call('GET', DRIVE), 401);
  sim.revoked = false;
  refused(await call('GET', FORMS), 404); refused(await call('POST', DRIVE, { name: 'x' }), 400);
  refused(await call('POST', `${FORMS}?unpublish=true`, info), 400); refused(await call('POST', FORMS, { info: { title: 'x', colour: 'red' } }), 400, /colour/);
  refused(await call('POST', FORMS, info, { 'Content-Type': 'text/plain' }), 400);
});

test('150 writes and 390 reads a minute, counted apart', async () => {
  const clock = { ...virtualClock(), sleep: async () => {} }, { sim } = setup({ clock }); // no time passes between requests
  const go = (method, url, body) => sim.fetch(url, { method, headers: { Authorization: `Bearer ${sim.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  for (let i = 0; i < 150; i++) assert.equal((await go('POST', FORMS, { info: { title: 'x' } })).status, 200);
  assert.equal((await go('POST', FORMS, { info: { title: 'x' } })).status, 429);
  for (let i = 0; i < 390; i++) assert.equal((await go('GET', `${FORMS}/none`)).status, 404);
  const last = await go('GET', `${FORMS}/none`);
  assert.equal(last.status, 429); assert.equal((await last.json()).error.status, 'RESOURCE_EXHAUSTED');
  assert.equal((await go('GET', DRIVE)).status, 200, 'Drive has its own limit');
  clock.advance(60_000);
  assert.equal((await go('POST', FORMS, { info: { title: 'x' } })).status, 200);
});

test('pieces can be damaged the way a person would', async () => {
  const { sim, create, batch } = setup(), { formId: id } = await create();
  assert.equal(sim.tamper('edit', id), false, 'nothing to damage yet');
  await batch(id, QUIZ, ask(0), ask(1), ask(2, ['Yes', 'No', 'Maybe']));
  const items = () => sim.view()[0].items, before = items();
  assert.ok(sim.tamper('move', id)); assert.deepEqual(items(), [before[1], before[0], before[2]]);
  assert.ok(sim.tamper('edit', id)); assert.match(items()[1], /\[x\] Yes \[x\] No/);
  assert.ok(sim.tamper('remove', id)); assert.equal(items().length, 2);
  assert.ok(sim.tamper('edit', id)); assert.equal(items()[1], 'Question 2 [x] Yes [x] No [ ] Maybe');
  assert.equal(sim.tamper('edit', 'myOwnPubQuiz'), false);
});

test('of the Drive addresses it shares with Google Sheets, it claims only those about forms', async () => {
  const { sim, create } = setup(), { formId: id } = await create(), search = q => `${DRIVE}?${new URLSearchParams({ q })}`;
  for (const ours of [FORMS, `${FORMS}/${id}:batchUpdate`, `${DRIVE}/${id}?fields=id`, search("mimeType = 'application/vnd.google-apps.form' and trashed = false")]) assert.equal(sim.matches(ours), true, ours);
  for (const other of [DRIVE, `${DRIVE}/wwdbSpreadsheet`, `${DRIVE}/unknown`, search("appProperties has { key='wwdb' and value='1' }"), 'https://sheets.googleapis.com/v4/spreadsheets/x', `https://example.com/drive/v3/files/${id}`, 'https://www.googleapis.com/calendar/v3/x']) assert.equal(sim.matches(other), false, other);
});
