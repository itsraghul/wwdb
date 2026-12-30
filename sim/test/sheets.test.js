import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetsSim } from '../sheets.js';
import { virtualClock } from '../kit.js';
import { SheetsBackend } from '../../apps/sheets/src/sheets-backend.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files', SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEET = 'application/vnd.google-apps.spreadsheet', ME = { Authorization: 'Bearer sim-token' };
const MINE = "appProperties has { key='wwdb' and value='1' } and trashed = false";
const TITLES = 'sheets.properties.title', COLOURS = 'sheets.data.rowData.values.userEnteredFormat.backgroundColorStyle';

function setup(options) {
  const clock = virtualClock(), sim = sheetsSim({ clock, ...options });
  const call = (method, url, query = {}, body) => sim.fetch(`${url}?${new URLSearchParams(query)}`, { method, headers: ME, body: body && JSON.stringify(body) });
  const json = async (...request) => { const r = await call(...request); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
  const error = async (code, ...request) => { const r = await call(...request); assert.equal(r.status, code, await r.clone().text()); return (await r.json()).error; };
  const create = async (more = {}) => (await json('POST', DRIVE, { fields: 'id' }, { name: 'x', mimeType: SHEET, appProperties: { wwdb: '1' }, ...more })).id;
  const batch = (id, ...requests) => call('POST', `${SHEETS}/${id}:batchUpdate`, {}, { requests });
  const titles = async id => (await json('GET', `${SHEETS}/${id}`, { fields: TITLES })).sheets.map(s => s.properties.title);
  const backend = () => new SheetsBackend({ getToken: () => sim.token, fetch: sim.fetch, wait: clock.sleep, now: clock.now });
  const open = async () => { const db = backend(); await db.connect('passphrase'); return db; };
  return { clock, sim, call, json, error, create, batch, titles, backend, open };
}
const tab = (sheetId, title, rowCount = 2, columnCount = 2) => ({ addSheet: { properties: { sheetId, title, gridProperties: { rowCount, columnCount } } } });
const cell = rgbColor => ({ userEnteredFormat: { backgroundColorStyle: { rgbColor } } });
const paint = (sheetId, ...rows) => ({ updateCells: { start: { sheetId }, rows: rows.map(values => ({ values })), fields: 'userEnteredFormat.backgroundColorStyle' } });

// ---------- Drive ----------
test('a search finds only this app\'s own files, by property and bin state', async () => {
  const { clock, json, error, create } = setup();
  assert.deepEqual(await json('GET', DRIVE), { kind: 'drive#fileList', incompleteSearch: false, files: [] });
  const first = await create();
  clock.advance(1000);
  const second = await create(), other = await create({ appProperties: { wwdb: "it's" } });
  const find = async (q, more = {}) => (await json('GET', DRIVE, { q, fields: 'files(id)', orderBy: 'createdTime', ...more })).files.map(f => f.id);
  assert.deepEqual(await find(MINE), [first, second]);
  assert.deepEqual(await find(MINE, { pageSize: 1 }), [first]);
  assert.deepEqual(await find(MINE, { orderBy: 'createdTime desc' }), [second, first]);
  assert.deepEqual(await find("appProperties has { key='wwdb' and value='it\\'s' }"), [other]);
  await json('PATCH', `${DRIVE}/${first}`, { fields: 'id' }, { trashed: true });
  assert.deepEqual(await find(MINE), [second]);
  assert.deepEqual(await find('trashed = true'), [first]);
  await error(400, 'GET', DRIVE, { q: 'appProperties = 1' });
  await error(400, 'GET', DRIVE, { q: 'trashed = false or trashed = true' });
  await error(400, 'GET', DRIVE, { fields: 'files(nope)' });
  await error(400, 'GET', DRIVE, { query: 'trashed = false' });
  await error(400, 'POST', DRIVE, {}, { name: 'x', mimeType: SHEET, title: 'x' });
});

test('the user\'s own file is invisible, and a bad login is refused in Google\'s words', async () => {
  const { sim, error } = setup(), own = sim.state.files[0].id;
  assert.equal((await error(404, 'GET', `${DRIVE}/${own}`)).message, `File not found: ${own}.`);
  await error(404, 'PATCH', `${DRIVE}/${own}`, {}, { trashed: true });
  assert.equal((await error(404, 'GET', `${SHEETS}/${own}`)).status, 'NOT_FOUND');
  sim.revoked = true;
  assert.equal((await error(401, 'GET', DRIVE)).status, 'UNAUTHENTICATED');
});

// ---------- Sheets ----------
test('colours come back as 32-bit decimals without zeros, and blanks are left out', async () => {
  const { json, create, batch } = setup(), id = await create();
  const response = await batch(id, tab(7, "it's", 4, 3), paint(7, [cell({ red: 232 / 255, green: 1, blue: 0 }), cell({}), {}], [cell({ blue: 0.3 })]));
  assert.deepEqual(await response.json(), { spreadsheetId: id, replies: [{ addSheet: { properties: { sheetId: 7, title: "it's", index: 1, sheetType: 'GRID', gridProperties: { rowCount: 4, columnCount: 3 } } } }, {}] });
  const { sheets } = await json('GET', `${SHEETS}/${id}`, { fields: `sheets(properties(sheetId),data.rowData.values.userEnteredFormat.backgroundColorStyle)`, ranges: "'it''s'" });
  const colour = rgbColor => ({ userEnteredFormat: { backgroundColorStyle: { rgbColor } } });
  assert.deepEqual(sheets, [{ properties: { sheetId: 7 }, data: [{ rowData: [{ values: [colour({ red: 0.9098039, green: 1 }), colour({})] }, { values: [colour({ blue: 0.3 })] }] }] }]);
  assert.equal(Math.fround(0.9098039), Math.fround(232 / 255));
  const plain = await json('GET', `${SHEETS}/${id}`);
  assert.ok(plain.sheets.length === 2 && plain.sheets.every(s => !s.data), 'cells are only sent when asked for');
});

test('a batch is applied fully or not at all', async () => {
  const { sim, create, batch, titles } = setup(), id = await create();
  const bad = [
    [tab(1, 'a'), tab(2, 'a')], [tab(1, 'a'), tab(1, 'b')], [tab(1, 'a'), { deleteSheet: { sheetId: 9 } }],
    [tab(1, 'a'), paint(1, [cell({}), cell({}), cell({})])], [tab(1, 'a'), paint(1, [], [], [])], [tab(1, 'a'), paint(1, [cell({ red: 2 })])],
    [tab(1, 'a'), { updateCells: { start: { sheetId: 1 }, rows: [] } }], [tab(1, 'a'), { sortRange: {} }], [tab(1, 'a'), { deleteSheet: { sheetId: 1 }, ...tab(2, 'b') }],
    [{ deleteSheet: { sheetId: 0 } }], [],
  ];
  const before = JSON.stringify(sim.state.files);
  for (const requests of bad) {
    const response = await batch(id, ...requests), { error } = await response.json();
    assert.deepEqual([response.status, error.code, error.status], [400, 400, 'INVALID_ARGUMENT'], JSON.stringify(requests));
    assert.equal(JSON.stringify(sim.state.files), before, error.message);
  }
  assert.equal((await batch(id, tab(1, 'a'), { deleteSheet: { sheetId: 0 } })).status, 200);
  assert.deepEqual(await titles(id), ['a']);
});

test('unknown fields, ranges and parameters are refused', async () => {
  const { error, create, call } = setup(), id = await create(), url = `${SHEETS}/${id}`;
  assert.match((await error(400, 'POST', `${url}:batchUpdate`, {}, { request: [] })).message, /Unknown name "request"/);
  assert.match((await error(400, 'POST', `${url}:batchUpdate`, {}, { requests: [{ deleteSheet: { id: 0 } }] })).message, /Unknown name "id" at 'requests\[0\]\.deleteSheet'/);
  for (const query of [{ fields: 'sheets.cells' }, { fields: 'sheets(properties' }, { ranges: 'Nope' }, { range: 'Sheet1' }]) await error(400, 'GET', url, query);
  assert.equal((await call('GET', url, { fields: COLOURS })).status, 200);
});

test('60 reads and 60 writes a minute, each with its own count', async () => {
  const { clock, error, json, create, batch } = setup(), id = await create();
  for (let i = 0; i < 60; i++) await json('GET', `${SHEETS}/${id}`, { fields: TITLES });
  const refused = await error(429, 'GET', `${SHEETS}/${id}`);
  assert.equal(refused.status, 'RESOURCE_EXHAUSTED');
  assert.match(refused.message, /Read requests per minute per user/);
  assert.equal((await batch(id, tab(1, 'a'))).status, 200);
  clock.advance(60_000);
  await json('GET', `${SHEETS}/${id}`);
});

// ---------- the existing connector ----------
test('the connector saves, restores in a second instance, lists and deletes, and leaves the user\'s file alone', async () => {
  const { sim, open } = setup(), own = structuredClone(sim.state.files[0]);
  const a = await open();
  await a.put('cus_1', { name: 'Asha 😀', mrr: 49 });
  await a.put('big', 'x'.repeat(3000));
  await a.put('cus_1', { name: 'Asha', mrr: 50 });
  const b = await open();
  assert.deepEqual(await b.get('cus_1'), { name: 'Asha', mrr: 50 });
  assert.equal((await b.get('big')).length, 3000);
  assert.deepEqual((await b.list()).map(r => r.key).sort(), ['big', 'cus_1']);
  const drawn = sim.view();
  assert.deepEqual([drawn.length, drawn.every(t => t.kind === 'tab' && t.items.every(c => /^#[0-9a-f]{6}$/.test(c)))], [3, true]);
  assert.equal(await b.delete('cus_1'), true);
  assert.equal(await a.get('cus_1'), undefined);
  assert.equal(sim.state.files.length, 2);
  assert.deepEqual(sim.state.files[0], own);
});

test('every kind of tampering is caught by the connector', async () => {
  const { sim, open, backend } = setup(), db = await open();
  await db.put('k', { name: 'Asha', plan: 'pro' });
  const clean = JSON.stringify(sim.state), find = cover => sim.view().find(t => t.name.startsWith('cover') === cover);
  for (const kind of ['move', 'remove', 'edit']) {
    const before = find(false).items;
    assert.equal(sim.tamper(kind, find(false).id), true);
    assert.equal(find(false).items.filter((c, i) => c !== before[i]).length, kind === 'move' ? 2 : 1);
    await assert.rejects(db.get('k'), { code: 'damaged' }, kind);
    assert.ok((await db.list())[0].error);
    Object.assign(sim.state, JSON.parse(clean));
  }
  assert.deepEqual(await db.get('k'), { name: 'Asha', plan: 'pro' });
  sim.tamper('edit', find(true).id);
  await assert.rejects(backend().connect('passphrase'), e => ['damaged', 'passphrase'].includes(e.code));
  assert.equal(sim.tamper('edit', `${sim.state.files[0].id}/0`), false, 'the user\'s own tabs are not containers');
});

test('a lost reply and a short rate limit are survived', async () => {
  const { sim, open } = setup(), db = await open();
  sim.fail(null, null, null, 'drop after'); // the file list, the tab list, the cover, then the save
  await assert.rejects(db.put('k', 'new'), { code: 'network' });
  assert.equal(await db.get('k'), 'new');
  sim.fail(429, 503);
  assert.equal(await db.get('k'), 'new');
});
