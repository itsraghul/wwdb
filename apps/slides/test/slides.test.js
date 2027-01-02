// Runs against a simulator written from Google's documentation, never the real Google Slides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SlidesBackend, LIMITS } from '../src/slides-backend.js';
import { slidesSim, TOO_FAST } from '../../../sim/slides.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';

const newSim = options => slidesSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new SlidesBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const RECORD = /^WWDB [0-9a-f]{24}-/, SLIDES = 'https://slides.googleapis.com/v1/presentations', DRIVE = 'https://www.googleapis.com/drive/v3/files';
// The user's own decks, and the files of the Sheets and Forms connectors.
const ownStuff = s => structuredClone(s.state.files.filter(f => !f.byApp || !f.deck || !/^WWDB /.test(f.name)));
const live = s => s.state.files.filter(f => f.byApp && f.deck && !f.trashed && /^WWDB /.test(f.name));
const records = s => live(s).filter(f => RECORD.test(f.name));
const shapesIn = f => f.deck.slides.flatMap(s => s.pageElements.filter(e => !e.shape?.placeholder));
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const DAY = 86_400_000, MOST = 40; // far more requests than one save sends

contract('Google Slides', { sim: newSim, make, big: 400, ownStuff });

// Changes what Google answers on the way back.
const rewrite = (s, matches, change) => async (url, options = {}) => {
  const r = await s.fetch(url, options);
  if (!r.ok || !matches(String(url), options.method ?? 'GET')) return r;
  const data = await r.json();
  change(data);
  return Response.json(data);
};
const isList = url => url.startsWith(`${DRIVE}?`);
const isRead = (url, method) => method === 'GET' && url.startsWith(`${SLIDES}/`);
const isCreate = (url, method) => method === 'POST' && url === SLIDES;

test('a save is three writes and makes a deck with nothing in it but shapes', async () => {
  const s = newSim(), db = await open(s), before = s.log.length;
  const { url, slides } = await db.put('k', 'hello');
  const [f] = records(s), shapes = shapesIn(f);
  assert.deepEqual(s.log.slice(before).filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(f.id, 'ID')}`), ['POST /v1/presentations', 'POST /v1/presentations/ID:batchUpdate', 'PATCH /drive/v3/files/ID']);
  assert.equal(url, `https://docs.google.com/presentation/d/${f.id}/edit`);
  assert.deepEqual(shapes.map(e => e.shape.shapeType), slides.flat().map(x => x.type));
  assert.equal(f.deck.slides.length, slides.length, 'the slide that Google starts with is gone');
  assert.ok(shapes.every(e => !e.shape.text && !e.title && !e.description));
});

test('a 100-byte record is 67 shapes on 3 slides, and a full one is 273 on 12', async () => {
  for (const [plain, count, pages] of [[100, 67, 3], [LIMITS.recordBytes, 273, 12]]) {
    const s = newSim(), value = 'x'.repeat(plain - JSON.stringify({ k: 'k', v: '' }).length);
    let largest = 0;
    const db = await open(s, { fetch: (url, o = {}) => { largest = Math.max(largest, o.body?.length ?? 0); return s.fetch(url, o); } });
    await db.put('k', value);
    assert.deepEqual([shapesIn(records(s)[0]).length, records(s)[0].deck.slides.length], [count, pages]);
    assert.ok(largest < 150_000, `${largest} bytes`);
    assert.equal(await db.get('k'), value);
  }
  const db = await open(newSim());
  await assert.rejects(db.put('k', 'x'.repeat(LIMITS.recordBytes)), { code: 'limit' });
});

test('every change to a shape or a slide that could change the data counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'x'.repeat(60));
  const f = records(s)[0], clean = structuredClone(f.deck), on = (n = 0) => f.deck.slides[n].pageElements, e = () => on()[5], STEP = 76_200;
  const paint = fill => { e().shape.shapeProperties.shapeBackgroundFill = fill; };
  const rgb = () => e().shape.shapeProperties.shapeBackgroundFill.solidFill.color.rgbColor;
  const cases = {
    'another type': () => { e().shape.shapeType = e().shape.shapeType === 'SUN' ? 'MOON' : 'SUN'; },
    'a type that is not ours': () => { e().shape.shapeType = 'TEXT_BOX'; },
    'another colour': () => { Object.assign(rgb(), rgb().red === 1 && !rgb().green && !rgb().blue ? { red: 0, blue: 1 } : { red: 1, green: 0, blue: 0 }); },
    'a slightly different colour': () => { rgb().green = rgb().green > 0.5 ? rgb().green - 0.05 : rgb().green + 0.05; },
    'a theme colour': () => { paint({ solidFill: { color: { themeColor: 'ACCENT1' } } }); },
    'no colour': () => { paint({ propertyState: 'NOT_RENDERED' }); },
    'a colour that is hidden': () => { paint({ ...e().shape.shapeProperties.shapeBackgroundFill, propertyState: 'NOT_RENDERED' }); },
    'see-through': () => { e().shape.shapeProperties.shapeBackgroundFill.solidFill.alpha = 0.5; },
    'moved by a step': () => { e().transform.translateX += on()[5].transform.translateX > 4 * 1_498_600 + 300_000 ? -STEP : STEP; },
    'moved by half a step': () => { e().transform.translateY += STEP / 2; },
    'moved to the corner, where Google leaves the zeros out': () => { e().transform.translateX = 0; e().transform.translateY = 0; },
    'turned': () => { Object.assign(e().transform, { scaleX: 0, scaleY: 0, shearX: -0.3, shearY: 0.3 }); },
    'turned a little': () => { Object.assign(e().transform, { shearX: -0.01, shearY: 0.01 }); },
    'flipped': () => { e().transform.scaleX *= -1; },
    'a first shape removed': () => { on().splice(1, 1); },
    'the last one removed': () => { on(-1 + f.deck.slides.length).pop(); },
    'all removed': () => { for (const x of f.deck.slides) x.pageElements = []; },
    'copied': () => { on().push({ ...structuredClone(e()), objectId: 'copied' }); },
    'grouped': () => { on().push({ objectId: 'group1', elementGroup: { children: on().splice(5, 2) } }); },
    'moved to the next slide': () => { on(1).push(on().pop()); },
    'slides swapped': () => { const { slides } = f.deck; [slides[0], slides[1]] = [slides[1], slides[0]]; },
    'a slide removed': () => { f.deck.slides.shift(); },
    'a slide copied': () => { f.deck.slides.push(structuredClone(f.deck.slides[0])); },
    'text typed into a shape': () => { e().shape.text = { textElements: [{ textRun: { content: 'Synergy\n' } }] }; },
    'a picture added': () => { on().push({ objectId: 'picture1', image: {} }); },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    f.deck = structuredClone(clean);
    hurt();
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  f.deck = clean;
  assert.equal(await db.get('k'), 'x'.repeat(60));
});

test('what Google or a person changes without touching the data does no harm', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'x'.repeat(60));
  const { deck } = records(s)[0];
  for (const slide of deck.slides) {
    slide.pageElements.reverse(); // brought to the front, or sent to the back
    for (const e of slide.pageElements) {
      e.objectId = `g${e.objectId}`; // "you cannot depend on an object ID being unchanged"
      if (e.shape.placeholder) continue;
      e.transform.scaleX *= 1.5; // stretched
      e.transform = { ...e.transform, translateX: e.transform.translateX / 12_700, translateY: e.transform.translateY / 12_700, unit: 'PT' };
      e.shape.text = { textElements: [{ paragraphMarker: {} }, { textRun: { content: '\n' } }] };
      e.shape.shapeProperties.outline = { propertyState: 'NOT_RENDERED' };
    }
  }
  deck.slides.push({ objectId: 'blank9', pageElements: [], notes: '' });
  deck.slides[0].notes = 'Smile here';
  assert.equal(await db.get('k'), 'x'.repeat(60));
});

test('a new deck works whether or not Google says how it starts', async () => {
  // Without the first slide in the answer, it stays. It is blank, so it does no harm.
  const s = newSim(), db = await open(s, { fetch: rewrite(s, isCreate, d => { delete d.slides; }) });
  await db.put('k', 'v');
  assert.equal(await db.get('k'), 'v');
  assert.equal(records(s)[0].deck.slides[0].objectId, 'first');
  await db.erase();
  assert.deepEqual(live(s), []);
});

test('a presentation whose title did not become its name is named before it is filled', async () => {
  const s = newSim(), names = [];
  const fetch = async (url, o = {}) => {
    if (String(url).endsWith(':batchUpdate')) names.push(s.state.files.at(-1).name);
    const r = await s.fetch(url, o);
    if (isCreate(String(url), o.method)) s.state.files.at(-1).name = 'Untitled presentation';
    return r;
  };
  const db = await open(s, { fetch });
  await db.put('k', 'v');
  assert.equal(await db.get('k'), 'v');
  assert.equal(names.length, 2); assert.ok(names.every(n => /^WWDB writing /.test(n)), names.join());
});

test('the files of the other Google connectors are never mistaken for these', async () => {
  const s = newSim(), mine = ownStuff(s), db = await open(s);
  await db.put('k', 'v');
  const form = s.state.files.find(f => f.id === 'wwdbForm');
  assert.equal(form.name, 'WWDB cover 00000000');
  form.name = records(s)[0].name;
  assert.equal(await db.get('k'), 'v', 'not seen as a second copy');
  form.name = 'WWDB cover 00000000';
  await db.erase();
  assert.deepEqual(ownStuff(s), mine);
});

test('a presentation holding something the user added is never put in the bin', async () => {
  const box = (said, more) => ({ objectId: 'mine1', transform: { scaleX: 1, scaleY: 1, translateX: 1, translateY: 1, unit: 'EMU' }, shape: { shapeType: 'TEXT_BOX', shapeProperties: {}, ...(said && { text: { textElements: [{ textRun: { content: `${said}\n` } }] } }), ...more } });
  const star = { objectId: 'mine2', transform: box().transform, shape: { shapeType: 'STAR_5', shapeProperties: { shapeBackgroundFill: { solidFill: { color: { themeColor: 'LIGHT2' } } } } } };
  const additions = {
    'Who brings cake': d => { d.slides[0].pageElements.push(box('Who brings cake?')); },
    'Typed into ours': d => { d.slides[0].pageElements[3].shape.text = { textElements: [{ textRun: { content: 'Typed into ours' } }] }; },
    'Quarterly vibes': d => { d.slides.push({ objectId: 'mine3', notes: '', pageElements: [box('Quarterly vibes', { placeholder: { type: 'TITLE' } })] }); },
    'Alt text': d => { d.slides[0].pageElements[3].description = 'Alt text'; },
    'a shape': d => { d.slides[0].pageElements.push(star); },
    'not a shape': d => { d.slides[0].pageElements.push({ objectId: 'mine4', image: {} }); },
    'on slide 1': d => { d.slides[0].pageElements.push({ objectId: 'mine5', elementGroup: { children: [d.slides[0].pageElements.pop(), star] } }); },
    'speaker notes "Breathe': d => { d.slides[0].notes = 'Breathe in'; },
    'background picture': d => { d.slides[0].background = { stretchedPictureFill: { contentUrl: 'https://example.com/cat.png' } }; },
    'a comment': d => { d.comments = [{ id: 'c1', status: 'OPEN', headPost: { content: 'Why?' } }]; },
  };
  for (const [what, add] of Object.entries(additions)) {
    const s = newSim(), db = await open(s);
    await db.put('other', 1); await db.put('k', 'old'); // 'k' last, so that erase would reach 'other' first
    const f = live(s).at(-1), refused = { code: 'slides', message: new RegExp(`"${f.name}".*${what}`) };
    const clean = structuredClone(f.deck);
    add(f.deck);
    const changed = structuredClone(f.deck), binned = () => s.state.files.filter(f => f.trashed).length, before = binned();
    await assert.rejects(db.delete('k'), refused, what);
    await assert.rejects(db.forget(f.name.slice(5, 29)), refused, what);
    await assert.rejects(db.erase(), refused, what);
    assert.equal(binned(), before, 'erase removes nothing at all if it has to refuse');
    assert.equal(await db.get('other'), 1);
    // A save still works, keeps the deck, and says so.
    s.clock.advance(5000);
    assert.match((await db.put('k', 'new')).warning, refused.message, what);
    assert.equal(await db.get('k'), 'new');
    assert.deepEqual([f.trashed, f.deck], [false, changed]);
    f.deck = clean;
    await db.erase();
    assert.deepEqual(live(s), []);
  }
});

test('our own shapes can be binned however they were moved, repainted, copied or grouped', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const [slide] = records(s)[0].deck.slides, at = slide.pageElements;
  at[2].transform.translateX = 5; at[3].shape.shapeType = 'CLOUD_CALLOUT'; at[4].shape.shapeProperties.shapeBackgroundFill = { solidFill: { color: { themeColor: 'DARK1' } } };
  at.push({ ...structuredClone(at[5]), objectId: 'g123_0_0' }, { objectId: 'g124_0_0', elementGroup: { children: at.splice(6, 2) } });
  await assert.rejects(db.get('k'), { code: 'damaged' });
  assert.equal(await db.delete('k'), true);
  assert.deepEqual(records(s), []);
});

test("someone else's presentation with one of our names is never touched", async () => {
  const s = newSim(), old = Math.floor((s.clock.now() - 3 * DAY) / 1000).toString(36);
  // Visible to the app, as if the user had opened it with WWDB once.
  for (const [i, name] of ['WWDB cover 00000000', `WWDB writing 00000001 ${old}`].entries()) s.state.files.push({ ...structuredClone(s.state.files[0]), id: `theirs${i}`, name, byApp: true, ownedByMe: false });
  const theirs = () => structuredClone(s.state.files.filter(f => f.id.startsWith('theirs'))), before = theirs(), db = await open(s);
  await db.put('k', 1); await db.put('k', 2); await db.erase();
  assert.deepEqual(theirs(), before);
});

test('an unclear or incomplete list stops everything before a write', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 1);
  const before = writes(s);
  for (const [change, message] of [[d => { for (const f of d.files) delete f.ownedByMe; }, /who owns/], [d => { d.incompleteSearch = true; }, /every presentation/]]) {
    await assert.rejects(make(s, { fetch: rewrite(s, isList, change) }).connect('passphrase'), { code: 'slides', message });
  }
  assert.equal(writes(s), before);
});

test('long lists are read to the last page', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  // 1,200 other presentations this app may see, with ours at the very end.
  const [cover, record] = [live(s)[0], records(s)[0]], rest = s.state.files.filter(f => f !== cover && f !== record);
  s.state.files = [...rest, ...Array.from({ length: 1200 }, (_, i) => ({ ...structuredClone(rest[0]), id: `f${i}`, name: 'Holiday photos', byApp: true })), cover, record];
  const from = s.log.length;
  assert.equal(await db.get('k'), 'v');
  assert.equal(s.log.slice(from).filter(r => r.path === '/drive/v3/files').length, 6, 'three pages, one of them empty, read twice to be sure');
  assert.equal(await (await open(s)).get('k'), 'v');
});

test('a presentation binned while the list is being read never hides another record', async () => {
  const names = Array.from({ length: 6 }, (_, i) => `k${i}`), s = newSim(), a = await open(s);
  for (const name of names) { s.clock.advance(DAY); await a.put(name, name); }
  const kept = JSON.stringify(s.state);
  for (const binned of names.keys()) {
    s.state = JSON.parse(kept);
    let pages = 0, armed = false;
    const b = await open(s, { fetch: async (url, o) => {
      const r = await s.fetch(url, o);
      if (armed && isList(String(url)) && ++pages === 1) records(s)[binned].trashed = true;
      return r;
    } });
    armed = true;
    const values = [];
    for (const name of names) values.push(await b.get(name));
    assert.ok(pages > 1, 'the list had several pages');
    assert.deepEqual(values.map((v, i) => v === undefined ? i : null).filter(i => i !== null), [binned], `only the binned record is gone, binned ${binned}`);
  }
});
test('a list that never holds still gives an error, not a missing record', async () => {
  const s = newSim(), a = await open(s);
  for (const name of ['k0', 'k1', 'k2']) { s.clock.advance(DAY); await a.put(name, name); }
  let n = 0;
  const b = await open(s), before = writes(s);
  const c = make(s, { fetch: rewrite(s, isList, d => { d.files.push({ id: `new${n++}`, name: 'Another deck', ownedByMe: true }); }) });
  await assert.rejects(c.connect('passphrase'), { code: 'slides', message: /kept changing/ });
  assert.equal(writes(s), before);
  assert.equal(await b.get('k0'), 'k0');
});

test('presentations in the bin do not count, and a restored old version never wins', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'old');
  const old = records(s)[0];
  s.clock.advance(5000);
  await db.put('k', 'new');
  assert.equal(old.trashed, true, 'the old version went to the bin, not away for good');
  old.trashed = false;
  assert.equal(await db.get('k'), 'new');
  await db.put('k', 'newer');
  assert.deepEqual([old.trashed, records(s).length, await db.get('k')], [true, 1, 'newer']);
  assert.ok(s.log.every(r => r.method !== 'DELETE'));
});

test("each of Google's refusals is told apart", async () => {
  const s = newSim(), waits = [];
  await (await open(s)).put('k', 'old');
  // Refuses the first `times` writes sent to one of the two services.
  const refuse = (base, answer, times = Infinity) => (url, o = {}) => (o.method ?? 'GET') === 'GET' || !String(url).startsWith(base) || times-- <= 0 ? s.fetch(url, o) : Promise.resolve(answer());
  const attempt = async (base, answer, times) => {
    waits.length = 0;
    s.clock.advance(DAY);
    const db = make(s, { fetch: refuse(base, answer, times), onWait: ms => waits.push(ms) });
    await db.connect('passphrase');
    const result = await db.put('k', 'new').then(() => 'saved', e => e), plain = await open(s);
    assert.equal(await plain.get('k'), result === 'saved' ? 'new' : 'old');
    if (result === 'saved') { s.clock.advance(5000); await plain.put('k', 'old'); }
    return result;
  };
  const slides429 = () => Response.json({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
  for (const [base, answer] of [[SLIDES, slides429], ...TOO_FAST.map(a => [DRIVE, a])]) {
    assert.equal(await attempt(base, answer, 1), 'saved');
    assert.deepEqual(waits, [60_000]);
    assert.equal((await attempt(base, answer)).code, 'limit');
  }
  const drive403 = reason => () => Response.json({ error: { code: 403, message: `Because ${reason}`, errors: [{ domain: 'global', reason }] } }, { status: 403 });
  for (const [reason, code, message] of [['dailyLimitExceeded', 'limit', /no quota left/], ['insufficientPermissions', 'auth', /permission/], ['storageQuotaExceeded', 'slides', /Because storageQuotaExceeded/]]) {
    const e = await attempt(DRIVE, drive403(reason));
    assert.equal(e.code, code, reason); assert.match(e.message, message);
    assert.deepEqual(waits, [], `${reason} is not retried`);
  }
  // Slides words a missing permission in its own way.
  const missing = await attempt(SLIDES, () => Response.json({ error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }, { status: 403 }));
  assert.equal(missing.code, 'auth'); assert.match(missing.message, /permission/);
  // The API was never switched on in the Cloud project.
  const off = await attempt(SLIDES, () => Response.json({ error: { code: 403, message: 'Google Slides API has not been used', status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }, { status: 403 }));
  assert.equal(off.code, 'slides'); assert.match(off.message, /has not been used/);
});

test('a missing permission and an ended login are explained', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  s.scopes = [];
  await assert.rejects(make(s).connect('passphrase'), { code: 'auth', message: /permission/ });
  await assert.rejects(db.get('k'), { code: 'auth', message: /permission/ });
  s.scopes = newSim().scopes;
  assert.equal(await db.get('k'), 'v');
  // The login ends at each point of a save. Nothing changes, and the next login can finish the job.
  for (let after = 0; after < 5; after++) {
    s.clock.advance(5000);
    let left = after, on = false;
    const ending = await open(s, { fetch: (url, o = {}) => { if (on && (o.method ?? 'GET') !== 'GET' && left-- <= 0) s.revoked = true; return s.fetch(url, o); } });
    on = true;
    const result = await ending.put('k', `v${after}`).then(r => r, e => e);
    s.revoked = false;
    const now = await db.get('k');
    if (result instanceof Error) { assert.equal(result.code, 'auth', result.stack); assert.equal(now, 'v'); }
    else { assert.equal(now, `v${after}`); s.clock.advance(5000); await db.put('k', 'v'); }
  }
});

test('a connection dropped at any request leaves the old value or the new one, and says which is possible', async () => {
  for (const trouble of ['drop', 'drop after', 500]) for (let at = 0; at < MOST; at++) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(5000);
    const from = s.log.length;
    s.fail(...Array(at).fill(null), trouble);
    const result = await db.put('k', 'new').then(r => r, e => e), requests = s.log.length - from;
    s.fail();
    const what = `${trouble} at request ${at}: ${result.message ?? 'saved'}`, now = await db.get('k');
    if (!(result instanceof Error)) assert.equal(now, 'new', what);
    else if (/Nothing was saved/.test(result.message)) assert.equal(now, 'old', what);
    else { assert.match(result.message, /Refresh the list/, what); assert.ok(['old', 'new'].includes(now), what); }
    // Whatever happened, the next save works, and a day later nothing is left behind.
    s.clock.advance(2 * DAY);
    await db.put('k', 'after');
    assert.equal(await db.get('k'), 'after', what);
    assert.deepEqual([live(s).length, records(s).length], [2, 1], what);
    if (at >= requests) break;
  }
});

test('two windows never lose a save without saying so', async () => {
  const s = newSim(), a = await open(s), b = await open(s);
  await a.put('k', 'start');
  s.clock.advance(5000);
  // Window b saves the same record in the middle of a's save, at each of its requests in turn.
  for (let at = 0; at < MOST; at++) {
    let n = 0, other = null, on = false;
    const slow = await open(s, { fetch: async (url, o) => { if (on && n++ === at) { on = false; other = await b.put('k', `b${at}`).then(() => 'saved', e => e.code); } return s.fetch(url, o); } });
    on = true;
    const mine = await slow.put('k', `a${at}`).then(() => 'saved', e => e.code);
    if (other === null) { assert.ok(at > 8, 'every request had its turn'); break; }
    s.clock.advance(5000);
    const now = await a.get('k');
    assert.ok([mine, other].includes('saved'), `${at}: ${mine}, ${other}`);
    // If both were saved, the later one counts. That is b's only once a's save was confirmed and it was clearing up.
    assert.equal(now, mine === 'saved' && (other !== 'saved' || at < 10) ? `a${at}` : `b${at}`, `${at}: ${mine}, ${other}`);
    if (other === 'saved' && mine !== 'saved') assert.equal(mine, 'conflict');
    assert.equal(records(s).length, 1);
  }
});

test('a database erased in the middle of a save leaves nothing behind, and the save does not claim to have worked', async () => {
  for (let at = 0, fired = true; fired && at < MOST; at++) {
    const s = newSim(), a = await open(s), b = await open(s);
    await a.put('k', 'old');
    s.clock.advance(5000);
    let n = 0, on = false;
    fired = false;
    const slow = await open(s, { fetch: async (url, o) => { if (on && n++ === at) { on = false; fired = true; await b.erase(); } return s.fetch(url, o); } });
    on = true;
    const result = await slow.put('k', 'new').then(r => r, e => e);
    if (!fired) { assert.ok(at > 8); break; }
    // Only once the save was confirmed, while the old copy is being removed, may an erase come after it.
    if (!(result instanceof Error)) assert.ok(n > 9, `request ${at}`); else assert.ok(['conflict', 'missing'].includes(result.code), `request ${at}: ${result.stack}`);
    const left = live(s).map(f => f.name);
    assert.ok(left.every(name => /^WWDB writing /.test(name)), `request ${at} left ${left}`);
  }
});

test('two windows setting up at once end up with one database', async () => {
  const s = newSim(), results = await Promise.allSettled([make(s), make(s), make(s)].map(async (db, i) => { await db.connect('passphrase'); await db.put(`k${i}`, i); return db; }));
  assert.ok(results.every(r => r.status === 'fulfilled' || r.reason.code === 'conflict'), JSON.stringify(results));
  assert.ok(live(s).filter(f => /cover/.test(f.name)).length <= 1);
  const db = await open(s).catch(e => { assert.equal(e.code, 'conflict'); s.clock.advance(3600_000); return open(s); });
  for (const [i, r] of results.entries()) if (r.status === 'fulfilled') assert.equal(await db.get(`k${i}`), i);
});

test('a list that is slow to show a save gives the right value or an error', async () => {
  for (const lag of [1000, 20_000, 50_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(60_000);
    const seen = [{ at: 0, files: structuredClone(s.state.files) }];
    // Each list shows the files as they were `lag` milliseconds earlier.
    const slow = await open(s, { fetch: async (url, o) => {
      const real = s.state.files;
      if (isList(String(url))) s.state.files = structuredClone(seen.findLast(x => x.at <= s.clock.now() - lag).files);
      try { return await s.fetch(url, o); }
      finally { s.state.files = real; seen.push({ at: s.clock.now(), files: structuredClone(real) }); }
    } });
    const result = await slow.put('k', 'new').then(() => 'saved', e => e.message);
    if (lag < 30_000) assert.equal(result, 'saved'); else assert.match(result, /does not show the save yet/);
    s.clock.advance(60_000);
    assert.equal(await (await open(s)).get('k'), 'new', String(lag));
  }
});

test('starting over removes a database that cannot be opened, and only that', async () => {
  const s = newSim(), mine = ownStuff(s), db = await open(s);
  await db.put('k', 'v');
  await assert.rejects(make(s).startOver('passphrase'), { code: 'conflict' });
  live(s).find(f => /cover/.test(f.name)).trashed = true;
  await assert.rejects(make(s).connect('passphrase'), e => e.code === 'damaged' && e.startOver);
  const again = make(s);
  await again.startOver('passphrase');
  assert.deepEqual(await again.list(), []);
  assert.equal(live(s).length, 1);
  assert.deepEqual(ownStuff(s), mine);
});
