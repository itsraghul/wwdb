// Tests for the Google Slides simulator itself, against the facts in docs/apis/slides.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slidesSim } from '../slides.js';
import { virtualClock } from '../kit.js';

const SLIDES = 'https://slides.googleapis.com/v1/presentations', DRIVE = 'https://www.googleapis.com/drive/v3/files', PT = 12_700;
const DECKS = "mimeType = 'application/vnd.google-apps.presentation'";
const points = magnitude => ({ magnitude, unit: 'PT' });
const shape = (objectId, pageObjectId = 'page1', more = {}) => ({ createShape: { objectId, shapeType: 'HEART', elementProperties: {
  pageObjectId, size: { width: points(70), height: points(50) }, transform: { scaleX: 1, scaleY: 1, translateX: 100, translateY: 40, unit: 'PT' },
}, ...more } });
const paint = (objectId, rgbColor) => ({ updateShapeProperties: { objectId, fields: 'shapeBackgroundFill.solidFill.color', shapeProperties: { shapeBackgroundFill: { solidFill: { color: { rgbColor } } } } } });
const page = objectId => ({ createSlide: { objectId } });

function setup(options = {}) {
  const clock = virtualClock(), sim = slidesSim({ clock, ...options });
  const call = async (method, url, body, headers = {}) => {
    const r = await sim.fetch(url, { method, headers: { Authorization: `Bearer ${sim.token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: text ? JSON.parse(text) : null };
  };
  const create = async (title = 'My deck') => (await call('POST', SLIDES, { title })).data;
  const batch = (id, ...requests) => call('POST', `${SLIDES}/${id}:batchUpdate`, { requests });
  const get = async (id, query = '') => (await call('GET', `${SLIDES}/${id}${query}`)).data;
  const list = async (params = {}) => {
    const files = [], sizes = [];
    for (let pageToken; ;) {
      const { status, data } = await call('GET', `${DRIVE}?${new URLSearchParams({ ...params, ...(pageToken && { pageToken }) })}`);
      assert.equal(status, 200, JSON.stringify(data));
      files.push(...data.files); sizes.push(data.files.length);
      if (!(pageToken = data.nextPageToken)) return { files, sizes };
    }
  };
  const refused = (r, status, pattern = /./) => { assert.equal(r.status, status, JSON.stringify(r.data)); assert.equal(r.data.error.code, status); assert.match(JSON.stringify(r.data), pattern); };
  return { sim, clock, call, create, batch, get, list, refused };
}

test('a deck can be made in one batch, renamed, read and put in the bin', async () => {
  const { sim, call, create, batch, get, list } = setup(), made = await create(), id = made.presentationId;
  assert.equal(made.title, 'My deck');
  assert.deepEqual(made.slides[0].pageElements.map(e => e.shape.placeholder.type), ['CENTERED_TITLE', 'SUBTITLE'], 'a new deck is not empty');
  const { status, data } = await batch(id, page('page1'), shape('heart1'), paint('heart1', { red: 1, blue: 0.4 }), { deleteObject: { objectId: made.slides[0].objectId } });
  assert.equal(status, 200);
  assert.deepEqual(data.replies, [{ createSlide: { objectId: 'page1' } }, { createShape: { objectId: 'heart1' } }, {}, {}]);
  assert.deepEqual((await call('PATCH', `${DRIVE}/${id}?fields=id,name`, { name: 'Renamed' })).data, { id, name: 'Renamed' });
  assert.equal((await get(id)).title, 'Renamed');
  assert.deepEqual(sim.view().find(d => d.id === id), { id, name: 'Renamed', kind: 'presentation', items: ['Slide 1: #ff0066 heart at 100, 40'] });
  await call('PATCH', `${DRIVE}/${id}`, { trashed: true });
  assert.equal(sim.view().some(d => d.id === id), false);
  assert.equal((await list({ q: `${DECKS} and trashed = false` })).files.some(f => f.id === id), false);
  assert.equal((await list({ q: DECKS })).files.some(f => f.id === id), true, 'without trashed = false, the bin is listed too');
  assert.equal((await get(id)).presentationId, id);
});

test('sizes come back changed, positions nearly the same, and zeros not at all', async () => {
  const { create, batch, get } = setup(), { presentationId: id } = await create();
  await batch(id, page('page1'), shape('heart1'), paint('heart1', { red: 0.2, green: 0, blue: 1 }));
  const [number, heart] = (await get(id)).slides[1].pageElements, { size, transform, shape: { shapeType, shapeProperties } } = heart;
  assert.equal(number.shape.placeholder.type, 'SLIDE_NUMBER');
  assert.equal(shapeType, 'HEART');
  assert.deepEqual(size.width, { magnitude: 3_000_000, unit: 'EMU' });
  assert.ok(Math.abs(transform.scaleX * 3_000_000 - 70 * PT) < 200 && Math.abs(transform.scaleY * 3_000_000 - 50 * PT) < 200);
  assert.ok(Math.abs(transform.translateX - 100 * PT) <= 100 && Math.abs(transform.translateY - 40 * PT) <= 100);
  assert.equal(transform.unit, 'EMU');
  assert.deepEqual(shapeProperties.shapeBackgroundFill, { solidFill: { color: { rgbColor: { red: Math.fround(0.2), blue: 1 } } } });
});

test('a batch applies fully or not at all, in order', async () => {
  const { create, batch, get, refused } = setup(), { presentationId: id, slides } = await create(), before = await get(id);
  for (const [requests, why] of [
    [[shape('heart1'), page('page1')], /page1/],
    [[page('page1'), shape('heart1'), shape('heart1')], /unique/],
    [[page('page1'), shape('page1')], /unique/],
    [[page('page1'), shape('heart1'), paint('heart2', { red: 1 })], /heart2/],
    [[page('page1'), shape('abc')], /objectId/],
    [[page('page1'), shape('heart1', 'page1', { shapeType: 'CUSTOM' })], /shapeType/],
    [[page('page1'), shape('heart1', 'page1', { text: 'hi' })], /Unknown name/],
    [[page('page1'), shape('heart1'), paint('heart1', { red: 1.2 })], /red/],
    [[page('page1'), { createShape: { objectId: 'heart1', shapeType: 'HEART', elementProperties: { pageObjectId: 'page1' } } }], /transform/],
    [[{ deleteObject: { objectId: slides[0].objectId } }], /at least one slide/],
    [[{ insertText: { objectId: 'x', text: 'y' } }], /insertText/],
    [[], /at least one request/],
  ]) refused(await batch(id, ...requests), 400, why);
  assert.deepEqual(await get(id), before);
  assert.equal((await batch(id, page('page1'), { createSlide: { objectId: 'page0', insertionIndex: 0 } })).status, 200);
  assert.deepEqual((await get(id)).slides.map(s => s.objectId), ['page0', slides[0].objectId, 'page1']);
});

test('only the title is used on creation, and a stale revision is refused', async () => {
  const { call, create, refused, get } = setup();
  refused(await call('POST', SLIDES, { title: 'x', slides: [] }), 400);
  refused(await call('POST', SLIDES, {}), 400);
  const { presentationId: id, revisionId } = await create(), write = requiredRevisionId => call('POST', `${SLIDES}/${id}:batchUpdate`, { requests: [page(`page${Math.random()}`.replace('.', ''))], writeControl: { requiredRevisionId } });
  const { data } = await write(revisionId);
  assert.equal((await get(id)).revisionId, data.writeControl.requiredRevisionId);
  refused(await write(revisionId), 400, /revision/);
});

test('a field mask returns only what it names, and comments come only when asked for', async () => {
  const { sim, create, get, call, refused } = setup(), { presentationId: id, slides } = await create();
  sim.state.files.at(-1).deck.comments = [{ id: 'c1', headPost: { content: 'Looks great' } }];
  assert.deepEqual(await get(id, '?fields=title,slides.objectId'), { title: 'My deck', slides: [{ objectId: slides[0].objectId }] });
  assert.deepEqual(await get(id, '?fields=slides(objectId,slideProperties.notesPage.pageType),comments'), { slides: [{ objectId: slides[0].objectId, slideProperties: { notesPage: { pageType: 'NOTES' } } }] });
  assert.equal((await get(id)).comments, undefined);
  assert.equal((await get(id, '?commentsViewMode=COMMENTS_VIEW_MODE_DEFAULT_FOR_CURRENT_ACCESS')).comments.length, 1);
  refused(await call('GET', `${SLIDES}/${id}?fields=slides(shapes)`), 400, /field selection/);
  refused(await call('GET', `${SLIDES}/${id}?fields=slides(objectId`), 400, /field selection/);
  refused(await call('GET', `${SLIDES}/${id}?commentsViewMode=ALL`), 400);
  refused(await call('GET', `${SLIDES}/${id}?view=all`), 400);
});

test('only files this app may see exist, and the three kinds are told apart by type', async () => {
  const { sim, call, list, refused, create } = setup();
  refused(await call('GET', `${SLIDES}/myOwnDeckAboutCats`), 404);
  refused(await call('PATCH', `${DRIVE}/myOwnDeckAboutCats`, { trashed: true }), 404);
  refused(await call('GET', `${SLIDES}/wwdbForm`), 404);
  assert.deepEqual((await list()).files.map(f => f.id), ['bestManSpeech', 'wwdbSpreadsheet', 'wwdbForm']);
  assert.deepEqual((await list({ q: DECKS })).files.map(f => f.id), ['bestManSpeech']);
  refused(await call('GET', `${DRIVE}?q=${encodeURIComponent("colour = 'red'")}`), 400);
  refused(await call('GET', `${DRIVE}?orderBy=name`), 400);
  // Beside other simulators it answers for presentations only.
  const { presentationId: id } = await create();
  const ask = q => `${DRIVE}?${new URLSearchParams({ q })}`;
  assert.deepEqual([`${SLIDES}/x`, `${DRIVE}/${id}`, ask(DECKS), ask("mimeType = 'application/vnd.google-apps.form'"), `${DRIVE}/wwdbForm`, DRIVE].map(u => sim.matches(u)), [true, true, true, false, false, false]);
});

test('a list comes in short pages, one of them empty', async () => {
  const { create, list, call, refused } = setup();
  for (let i = 0; i < 6; i++) await create(`d${i}`);
  const { files, sizes } = await list({ q: DECKS, pageSize: 3 });
  assert.equal(files.length, 7);
  assert.ok(sizes.includes(0) && sizes[0] < 7, sizes.join());
  refused(await call('GET', `${DRIVE}?pageToken=nope`), 400);
});

test('an ended login, a missing permission and too many writes are refused in the words of each service', async () => {
  const { sim, clock, call, refused, create } = setup({ limits: { writesPerMinute: 2 } });
  await create(); await create();
  refused(await call('POST', SLIDES, { title: 'x' }), 429, /RESOURCE_EXHAUSTED/);
  clock.advance(60_001);
  await create();
  refused(await call('GET', DRIVE, null, { Authorization: 'Bearer old' }), 401, /authError/);
  refused(await call('GET', `${SLIDES}/x`, null, { Authorization: 'Bearer old' }), 401, /UNAUTHENTICATED/);
  sim.scopes = [];
  refused(await call('GET', DRIVE), 403, /insufficientPermissions/);
  refused(await call('GET', `${SLIDES}/x`), 403, /ACCESS_TOKEN_SCOPE_INSUFFICIENT/);
});

test('tampering always changes what a deck looks like', async () => {
  const { sim, create, batch } = setup(), { presentationId: id } = await create();
  assert.equal(sim.tamper('move', id), false, 'nothing to move yet');
  await batch(id, page('page1'), shape('heart1'), paint('heart1', { red: 1 }), { createShape: { ...shape('other1').createShape, shapeType: 'CLOUD', elementProperties: { ...shape('x').createShape.elementProperties, transform: { scaleX: 1, scaleY: 1, translateX: 300, translateY: 40, unit: 'PT' } } } }, paint('other1', { blue: 1 }));
  const kept = JSON.stringify(sim.state), look = () => JSON.stringify(sim.view().find(d => d.id === id).items), before = look();
  for (const kind of ['move', 'remove', 'edit']) {
    sim.state = JSON.parse(kept);
    assert.equal(sim.tamper(kind, id), true, kind);
    assert.notEqual(look(), before, kind);
  }
  assert.equal(sim.tamper('burn', id), false);
  assert.equal(sim.tamper('edit', 'myOwnDeckAboutCats'), false);
});
