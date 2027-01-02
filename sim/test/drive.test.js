// Tests for the Google Drive simulator itself, against the facts in docs/apis/drive.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { driveSim } from '../drive.js';
import { virtualClock } from '../kit.js';

const DRIVE = 'https://www.googleapis.com/drive/v3/files', mimeType = 'application/vnd.google-apps.folder';
const ALL = 'id,name,mimeType,parents,trashed,explicitlyTrashed,ownedByMe,createdTime,modifiedTime';
const OLD = { createdTime: '2010-02-03T04:05:06.000Z', modifiedTime: '2019-08-07T06:05:04.000Z' };

function setup() {
  const clock = virtualClock(), sim = driveSim({ clock });
  const call = async (method, url, body, headers = {}) => {
    const r = await sim.fetch(url, { method, headers: { Authorization: `Bearer ${sim.token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: text ? JSON.parse(text) : null };
  };
  const make = async (name, more) => { const r = await call('POST', `${DRIVE}?fields=${ALL}`, { name, mimeType, ...more }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const get = async id => (await call('GET', `${DRIVE}/${id}?fields=${ALL}`)).data;
  const change = (id, body) => call('PATCH', `${DRIVE}/${id}?fields=${ALL}`, body);
  const list = async (q, more = {}) => {
    const files = [], sizes = [];
    for (let pageToken; ;) {
      const { status, data } = await call('GET', `${DRIVE}?${new URLSearchParams({ ...(q && { q }), ...more, ...(pageToken && { pageToken }) })}`);
      assert.equal(status, 200, JSON.stringify(data));
      files.push(...data.files); sizes.push(data.files.length);
      if (!(pageToken = data.nextPageToken)) return { files, names: files.map(f => f.name).sort(), sizes };
    }
  };
  const refused = (r, status, pattern = /./) => { assert.equal(r.status, status, JSON.stringify(r.data)); assert.equal(r.data.error.code, status); assert.match(JSON.stringify(r.data), pattern); };
  return { sim, clock, call, make, get, change, list, refused };
}

test('a folder can be made with both of its dates, inside another', async () => {
  const { sim, make, get } = setup(), box = await make('Box'), made = await make('New folder (1)', { parents: [box.id], ...OLD });
  assert.deepEqual(made, { id: made.id, name: 'New folder (1)', mimeType, parents: [box.id], trashed: false, explicitlyTrashed: false, ownedByMe: true, ...OLD });
  assert.deepEqual(await get(made.id), made);
  assert.equal(box.parents, undefined, 'My Drive itself is not the app\'s to see');
  assert.deepEqual(sim.view(), [{ id: box.id, name: 'Box', kind: 'folder', items: ['New folder (1)  created 2010-02-03 04:05:06, modified 2019-08-07 06:05:04'] }]);
});

test('dates keep thousandths of a second, in any time zone', async () => {
  const { make } = setup();
  const f = await make('a', { createdTime: '2010-01-01T02:00:00.123987+02:00', modifiedTime: '2010-01-01T00:00:01Z' });
  assert.deepEqual([f.createdTime, f.modifiedTime], ['2010-01-01T00:00:00.123Z', '2010-01-01T00:00:01.000Z']);
});

test('odd dates are refused', async () => {
  const { call, refused, list } = setup(), create = more => call('POST', DRIVE, { name: 'x', mimeType, ...more });
  refused(await create({ createdTime: '2030-01-01T00:00:00Z' }), 400, /future/);
  refused(await create({ modifiedTime: '2030-01-01T00:00:00Z' }), 400, /future/);
  refused(await create({ modifiedTime: OLD.createdTime, createdTime: OLD.modifiedTime }), 400, /before/);
  refused(await create({ modifiedTime: OLD.modifiedTime }), 400, /before/); // created now
  for (const createdTime of ['2010-01-01', 'yesterday', 1262304000, '2010-13-01T00:00:00Z', null]) refused(await create({ createdTime }), 400, /createdTime/);
  assert.equal((await list()).files.length, 1, 'only the spreadsheet');
});

test('any change sets a new modified date, unless one is given. The created date stays', async () => {
  const { clock, make, get, change, refused } = setup(), box = await make('Box'), { id } = await make('a', { parents: [box.id], ...OLD });
  clock.advance(60_000);
  const day = new Date(clock.now()).toISOString().slice(0, 16);
  for (const body of [{ name: 'b' }, { trashed: true }, { trashed: false }, {}]) {
    assert.equal((await change(id, { modifiedTime: OLD.modifiedTime })).data.modifiedTime, OLD.modifiedTime);
    assert.ok((await change(id, body)).data.modifiedTime.startsWith(day), JSON.stringify(body));
  }
  assert.equal((await change(id, { name: 'c', modifiedTime: OLD.modifiedTime })).data.modifiedTime, OLD.modifiedTime);
  refused(await change(id, { createdTime: OLD.createdTime }), 403, /fieldNotWritable/);
  refused(await change(id, { modifiedTime: '2009-01-01T00:00:00Z' }), 400);
  refused(await change(id, { parents: [box.id] }), 400);
  // Something added to a folder changes that folder, and not the ones around it or in it.
  const inner = await make('inner', { parents: [box.id], ...OLD }), before = await get(id);
  await change(box.id, { modifiedTime: new Date(clock.now() - 1).toISOString() });
  const outer = await get(box.id);
  await make('deep', { parents: [inner.id] });
  assert.notEqual((await get(inner.id)).modifiedTime, OLD.modifiedTime);
  assert.deepEqual([await get(box.id), await get(id)], [outer, before]);
  // Renaming or binning a folder leaves the dates of what is in it alone.
  await change(box.id, { name: 'Box 2' }); await change(box.id, { trashed: true });
  assert.deepEqual(await get(id), { ...before, trashed: true });
});

test('the bin takes a folder with everything in it, and gives it all back', async () => {
  const { sim, make, get, change, list } = setup(), box = await make('Box'), { id } = await make('a', { parents: [box.id] });
  await change(box.id, { trashed: true });
  assert.deepEqual([(await get(id)).trashed, (await get(id)).explicitlyTrashed], [true, false]);
  assert.deepEqual((await list('trashed = false')).names, ["World's Worst Database"]);
  assert.deepEqual((await list()).names, ['Box', 'World\'s Worst Database', 'a'], 'the bin is listed too unless the search says otherwise');
  const late = await make('late', { parents: [box.id] });
  assert.equal(late.trashed, true, 'what is added to a folder in the bin is in the bin');
  assert.deepEqual(sim.view(), []);
  await change(box.id, { trashed: false });
  assert.equal((await get(id)).trashed, false);
});

test('deleting a folder for good takes the user\'s own files with it, seen or not', async () => {
  const { sim, call, make } = setup(), box = await make('Box');
  await make('a', { parents: [box.id] });
  sim.state.files.find(f => f.id === 'myOwnPhoto').parent = box.id;
  assert.equal((await call('DELETE', `${DRIVE}/${box.id}`)).status, 204);
  assert.deepEqual(sim.state.files.map(f => f.id), ['myOwnFolder', 'myOwnEmpty', 'wwdbSpreadsheet']);
});

test('searches: folders, the start of a name, what is in a folder', async () => {
  const { sim, make, list, call, refused } = setup(), a = await make('WWDB one'), b = await make("Bob's WWDB"), c = await make('New folder (1)', { parents: [a.id] });
  await make('New folder (2)', { parents: [b.id] });
  const folders = `mimeType = '${mimeType}' and trashed = false`;
  assert.deepEqual((await list(folders)).names, ["Bob's WWDB", 'New folder (1)', 'New folder (2)', 'WWDB one']);
  assert.deepEqual((await list(`${folders} and name contains 'wwdb'`)).names, ['WWDB one']);
  assert.deepEqual((await list("name = 'Bob\\'s WWDB'")).names, ["Bob's WWDB"]);
  assert.deepEqual((await list(`'${a.id}' in parents and trashed = false`)).files.map(f => f.id), [c.id]);
  assert.deepEqual((await list(`('${a.id}' in parents or '${b.id}' in parents) and not name contains 'New folder (2'`)).names, ['New folder (1)']);
  assert.deepEqual((await list(`'${c.id}' in parents`)).files, []);
  // Files inside that the app didn't make are not mentioned.
  Object.assign(sim.state.files.find(f => f.id === 'myOwnPhoto'), { parent: a.id });
  assert.deepEqual((await list(`'${a.id}' in parents`)).names, ['New folder (1)']);
  const ask = q => call('GET', `${DRIVE}?${new URLSearchParams({ q })}`);
  refused(await ask("'nothing' in parents"), 404, /notFound/); refused(await ask("'myOwnFolder' in parents"), 404);
  refused(await ask(`'${a.id}' in parents or 'nothing' in parents`), 404);
  for (const q of ['nonsense', "name = 'a' or name = 'b' and trashed = false", "(name = 'a'", "name = 'a')", "mimeType contains 'x'", "name = 'a' name = 'b'", 'and']) refused(await ask(q), 400);
});

test('the app sees what it made, and nothing of the user', async () => {
  const { sim, call, change, list, refused } = setup(), before = JSON.stringify(sim.state.files);
  assert.deepEqual((await list()).files.map(f => f.id), ['wwdbSpreadsheet']);
  for (const id of ['myOwnFolder', 'myOwnPhoto', 'unknown']) {
    refused(await call('GET', `${DRIVE}/${id}`), 404, /notFound/);
    refused(await change(id, { trashed: true }), 404, /notFound/);
    refused(await call('DELETE', `${DRIVE}/${id}`), 404, /notFound/);
    refused(await call('POST', DRIVE, { name: 'x', mimeType, parents: [id] }), 404, /notFound/);
  }
  assert.equal(JSON.stringify(sim.state.files), before);
  Object.assign(sim.state.files[0], { byApp: true, ownedByMe: false }); // opened with the app, but somebody else's
  refused(await change('myOwnFolder', { trashed: true }), 403, /insufficientFilePermissions/);
});

test('lists come in pages that may be short or empty, in no useful order', async () => {
  const { call, make, list, refused } = setup();
  for (let i = 0; i < 9; i++) await make(`f${i}`);
  const q = `mimeType = '${mimeType}' and 'me' in owners and trashed = false`, { files, names, sizes } = await list(q, { pageSize: '4' });
  assert.deepEqual(sizes, [4, 0, 4, 1]);
  assert.deepEqual(names, Array.from({ length: 9 }, (_, i) => `f${i}`));
  assert.notDeepEqual(files.map(f => f.name), names);
  const { nextPageToken } = (await call('GET', `${DRIVE}?pageSize=4`)).data;
  refused(await call('GET', `${DRIVE}?${new URLSearchParams({ pageSize: 5, pageToken: nextPageToken })}`), 400);
  refused(await call('GET', `${DRIVE}?pageSize=0`), 400); refused(await call('GET', `${DRIVE}?orderBy=folder`), 400);
  assert.deepEqual(Object.keys((await call('GET', `${DRIVE}?fields=files(id)`)).data), ['files']);
  refused(await call('GET', `${DRIVE}?fields=files(size)`), 400);
});

test('a login, a permission and every field are checked', async () => {
  const { sim, call, make, list, refused } = setup(), { id } = await make('a'), body = { name: 'x', mimeType };
  refused(await call('GET', DRIVE, undefined, { Authorization: 'Bearer wrong' }), 401, /authError/);
  const { scopes } = sim;
  sim.scopes = []; refused(await call('POST', DRIVE, body), 403, /insufficientPermissions/); sim.scopes = scopes;
  sim.revoked = true; refused(await call('GET', DRIVE), 401); sim.revoked = false;
  for (const more of [{ colour: 'red' }, { description: 'x' }, { mimeType: 'text/plain' }, { name: 7 }, { parents: id }, { parents: [] }, { parents: [id, id] }]) refused(await call('POST', DRIVE, { ...body, ...more }), 400);
  refused(await call('POST', DRIVE, { name: 'x' }), 400);
  refused(await call('POST', `${DRIVE}?field=id`, body), 400); refused(await call('POST', `${DRIVE}?fields=nope`, body), 400);
  refused(await call('PATCH', `${DRIVE}/${id}`, { mimeType }), 400); refused(await call('PATCH', `${DRIVE}/${id}?fields=nope`, { name: 'b' }), 400);
  refused(await call('POST', DRIVE, body, { 'Content-Type': 'text/plain' }), 400);
  refused(await call('PUT', `${DRIVE}/${id}`, body), 404); refused(await call('GET', `${DRIVE}/${id}/permissions`), 404);
  assert.deepEqual((await list(`mimeType = '${mimeType}'`)).names, ['a']);
});

test('small folders can be damaged the way a person or another program would', async () => {
  const { sim, make } = setup(), box = await make('Box');
  assert.equal(sim.tamper('edit', box.id), false, 'nothing to damage yet');
  for (const [i, second] of ['01', '02', '03'].entries()) await make(`New folder (${i + 1})`, { parents: [box.id], ...OLD, createdTime: `2010-01-01T00:00:${second}Z` });
  const items = () => sim.view()[0].items, before = items();
  assert.ok(sim.tamper('move', box.id));
  assert.deepEqual(items().map(x => x.slice(-52)), [before[1], before[0], before[2]].map(x => x.slice(-52)));
  assert.ok(sim.tamper('edit', box.id)); assert.match(items()[1], /modified 2019-08-07 06:05:05/);
  assert.ok(sim.tamper('remove', box.id)); assert.equal(items().length, 2);
  assert.equal(sim.tamper('edit', 'myOwnFolder'), false); assert.equal(sim.tamper('explode', box.id), false);
});

test('of the Drive addresses it shares with other simulators, it claims only those about folders', async () => {
  const { sim, make } = setup(), { id } = await make('a'), search = q => `${DRIVE}?${new URLSearchParams({ q })}`;
  for (const ours of [DRIVE, `${DRIVE}?fields=id`, `${DRIVE}/${id}?fields=id`, search(`mimeType = '${mimeType}' and trashed = false`), search(`'${id}' in parents`)]) assert.equal(sim.matches(ours), true, ours);
  for (const other of [`${DRIVE}/wwdbSpreadsheet`, `${DRIVE}/unknown`, search("appProperties has { key='wwdb' and value='1' }"), search("mimeType = 'application/vnd.google-apps.form' and trashed = false"), 'https://sheets.googleapis.com/v4/spreadsheets/x', `https://example.com/drive/v3/files/${id}`, 'https://www.googleapis.com/calendar/v3/x']) assert.equal(sim.matches(other), false, other);
});
