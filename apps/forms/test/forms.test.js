// Runs against a simulator written from Google's documentation, never the real Google Forms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FormsBackend, LIMITS } from '../src/forms-backend.js';
import { formsSim, TOO_FAST } from '../../../sim/forms.js';
import { virtualClock } from '../../../sim/kit.js';
import { contract } from '../../../test/contract.js';

const newSim = options => formsSim({ clock: virtualClock(), ...options });
const make = (s, more = {}) => new FormsBackend({ getToken: () => s.token, fetch: s.fetch, now: s.clock.now, wait: s.clock.sleep, ...more });
const open = async (s, more) => { const db = make(s, more); await db.connect('passphrase'); return db; };
const RECORD = /^WWDB [0-9a-f]{24}-/, FORMS = 'https://forms.googleapis.com/v1/forms', DRIVE = 'https://www.googleapis.com/drive/v3/files';
// The user's own quiz, and the spreadsheet of the Sheets connector.
const ownStuff = s => structuredClone(s.state.files.filter(f => !f.byApp || !f.form));
const live = s => s.state.files.filter(f => f.byApp && f.form && !f.trashed);
const records = s => live(s).filter(f => RECORD.test(f.name));
const writes = s => s.log.filter(r => r.method !== 'GET').length;
const DAY = 86_400_000, MOST = 40; // far more requests than one save sends

contract('Google Forms', { sim: newSim, make, big: 100, ownStuff });

// Changes what Google answers on the way back.
const rewrite = (s, matches, change) => async (url, options = {}) => {
  const r = await s.fetch(url, options);
  if (!r.ok || !matches(String(url), options.method ?? 'GET')) return r;
  const data = await r.json();
  change(data);
  return Response.json(data);
};
const isList = url => url.startsWith(`${DRIVE}?`);
const isCreate = (url, method) => method === 'POST' && url.startsWith(`${FORMS}?`);

test('a save is three writes and makes a closed quiz that says nothing about the data', async () => {
  const s = newSim(), db = await open(s), before = s.log.length;
  const { url, quiz } = await db.put('k', 'hello');
  const [f] = records(s), { items, isQuiz, published, accepting, title } = f.form;
  assert.deepEqual(s.log.slice(before).filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace(f.id, 'ID')}`), ['POST /v1/forms', 'POST /v1/forms/ID:batchUpdate', 'PATCH /drive/v3/files/ID']);
  assert.equal(url, `https://docs.google.com/forms/d/${f.id}/edit`);
  assert.deepEqual([isQuiz, published, accepting, title], [true, false, false, 'General knowledge quiz']);
  assert.deepEqual(items.map(i => i.title), quiz.map(q => q.title));
  assert.equal(items.length, '{"k":"k","v":"hello"}'.length + 29);
});

test('a 100-byte record is 129 questions, and a full one fits what Google allows', async () => {
  for (const [plain, questions, options] of [[100, 129, 1161], [LIMITS.recordBytes, 157, 1413]]) {
    const s = newSim(), db = await open(s), empty = JSON.stringify({ k: 'k', v: '' }).length;
    let largest = 0;
    const big = await open(s, { fetch: (url, o = {}) => { largest = Math.max(largest, o.body?.length ?? 0); return s.fetch(url, o); } });
    await big.put('k', 'x'.repeat(plain - empty));
    const { items } = records(s)[0].form;
    assert.equal(items.length, questions);
    assert.equal(items.reduce((n, i) => n + i.questionItem.question.choiceQuestion.options.length, 0), options);
    assert.ok(items.length <= 300 && options <= 2000 && largest < 100_000, `${largest} bytes`);
    assert.equal(await db.get('k'), 'x'.repeat(plain - empty));
  }
  const db = await open(newSim());
  await assert.rejects(db.put('k', 'x'.repeat(LIMITS.recordBytes)), { code: 'limit' });
});

test('every change to a question, an answer or the quiz itself counts as damage', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  const f = records(s)[0], clean = structuredClone(f.form), q = i => f.form.items[i].questionItem.question, right = i => q(i).grading.correctAnswers.answers;
  const cases = {
    'an answer ticked': () => { right(5).push({ value: q(5).choiceQuestion.options.find(o => !right(5).some(a => a.value === o.value)).value }); },
    'an answer unticked': () => { const i = f.form.items.findIndex((_, i) => right(i).length > 1); right(i).pop(); },
    'the only answer unticked': () => { q(5).grading.correctAnswers.answers = []; },
    'the answer key removed': () => { delete q(5).grading; },
    'points changed': () => { q(5).grading.pointValue = 3; },
    'quiz mode turned off': () => { f.form.isQuiz = false; for (const i of f.form.items) delete i.questionItem.question.grading; },
    'quiz mode turned off and on again': () => { for (const i of f.form.items) delete i.questionItem.question.grading; },
    'only the quiz setting missing': () => { f.form.isQuiz = false; },
    'moved to the end': () => { f.form.items.push(f.form.items.shift()); },
    'swapped with a question that has the same options': () => { const { items } = f.form; [items[1], items[8]] = [items[8], items[1]]; },
    'first removed': () => { f.form.items.shift(); },
    'last removed': () => { f.form.items.pop(); },
    'all removed': () => { f.form.items = []; },
    'duplicated': () => { f.form.items.splice(4, 0, structuredClone(f.form.items[4])); },
    'retitled': () => { f.form.items[4].title = 'Which one?'; },
    'retyped': () => { q(4).choiceQuestion.type = 'DROP_DOWN'; },
    'shuffled': () => { q(4).choiceQuestion.shuffle = true; },
    'an "Other" option': () => { q(4).choiceQuestion.options.at(-1).isOther = true; },
    'an option renamed': () => { q(4).choiceQuestion.options[0].value = 'Cheese'; },
    'a description': () => { f.form.items[4].description = 'Think hard'; },
    'an image': () => { f.form.items[4].questionItem.image = { altText: 'A cat' }; },
    'a section': () => { f.form.items.splice(4, 0, { itemId: 'x', title: 'Part two', pageBreakItem: {} }); },
  };
  for (const [what, hurt] of Object.entries(cases)) {
    f.form = structuredClone(clean);
    hurt();
    await assert.rejects(db.get('k'), { code: 'damaged' }, what);
  }
  f.form = clean;
  assert.equal(await db.get('k'), 'v');
});

test('retitling the form or publishing it by hand does not hurt a record', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  Object.assign(records(s)[0].form, { title: 'Pub night', published: true, accepting: true });
  assert.equal(await db.get('k'), 'v');
});

test('a form is never left open, whatever Google does with a new one', async () => {
  const isOpen = s => live(s).some(f => f.form.published || f.form.accepting);
  // The documentation contradicts itself, so act out Google ignoring the request to start closed.
  const ignored = s => (url, o) => s.fetch(String(url).replace('?unpublished=true', ''), o);
  let s = newSim(), openAtFill = false;
  const db = await open(s, { fetch: (url, o) => { if (String(url).endsWith(':batchUpdate')) openAtFill ||= isOpen(s); return ignored(s)(url, o); } });
  await db.put('k', 'v');
  assert.equal(await db.get('k'), 'v'); assert.equal(openAtFill, false); assert.equal(isOpen(s), false);
  // An answer that doesn't say is not taken to mean closed.
  s = newSim();
  await open(s, { fetch: rewrite({ fetch: ignored(s) }, isCreate, d => { delete d.publishSettings; }) });
  assert.equal(isOpen(s), false);
  // If it can't be closed, the save fails and the form goes.
  s = newSim();
  const stuck = async (url, o) => String(url).endsWith(':setPublishSettings') ? Response.json({ publishSettings: { publishState: { isPublished: true, isAcceptingResponses: true } } }) : ignored(s)(url, o);
  await assert.rejects(open(s, { fetch: stuck }), { code: 'forms', message: /open to responses/ });
  assert.deepEqual(live(s), []);
});

test('a form whose name was ignored on creation is named before it is filled', async () => {
  const s = newSim(), names = [];
  const fetch = (url, o = {}) => {
    if (String(url).endsWith(':batchUpdate')) names.push(live(s).at(-1).name);
    return s.fetch(url, isCreate(String(url), o.method) ? { ...o, body: JSON.stringify({ info: { title: JSON.parse(o.body).info.title } }) } : o);
  };
  const db = await open(s, { fetch });
  await db.put('k', 'v');
  assert.equal(await db.get('k'), 'v');
  assert.equal(names.length, 2); assert.ok(names.every(n => /^WWDB writing /.test(n)), names.join());
});

test('the spreadsheet of the Sheets connector and the forms never mistake each other', async () => {
  const s = newSim(), sheet = s.state.files.find(f => !f.form), mine = ownStuff(s), db = await open(s);
  await db.put('k', 'v');
  // The search the Sheets connector uses finds no form.
  const search = async q => (await (await s.fetch(`${DRIVE}?${new URLSearchParams({ q })}`, { headers: { Authorization: `Bearer ${s.token}` } })).json()).files.map(f => f.id);
  assert.deepEqual(await search("appProperties has { key='wwdb' and value='1' } and trashed = false"), [sheet.id]);
  // Even a spreadsheet with one of our names is left alone.
  sheet.name = records(s)[0].name;
  assert.equal(await db.get('k'), 'v', 'not seen as a second copy');
  await db.erase();
  assert.equal(sheet.trashed, false);
  sheet.name = mine.find(f => f.id === sheet.id).name;
  assert.deepEqual(ownStuff(s), mine);
});

test("someone else's form with one of our names is never touched", async () => {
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
  for (const [change, message] of [[d => { for (const f of d.files) delete f.ownedByMe; }, /who owns/], [d => { d.incompleteSearch = true; }, /every form/]]) {
    await assert.rejects(make(s, { fetch: rewrite(s, isList, change) }).connect('passphrase'), { code: 'forms', message });
  }
  assert.equal(writes(s), before);
});

test('long lists are read to the last page', async () => {
  const s = newSim(), db = await open(s);
  await db.put('k', 'v');
  // 1,200 other forms this app made, with ours at the very end.
  const [cover, record] = [live(s)[0], records(s)[0]], rest = s.state.files.filter(f => f !== cover && f !== record);
  s.state.files = [...rest, ...Array.from({ length: 1200 }, (_, i) => ({ ...structuredClone(rest[0]), id: `f${i}`, name: 'Survey', byApp: true })), cover, record];
  const from = s.log.length;
  assert.equal(await db.get('k'), 'v');
  assert.equal(s.log.slice(from).filter(r => r.path === '/drive/v3/files').length, 6, 'three pages, one of them empty, read twice to be sure');
  assert.equal(await (await open(s)).get('k'), 'v');
});

// Found by scripts/soak.mjs: with the list in several pages, a form binned between two of them moved the rest up.
test('a form binned while the list is being read never hides another record', async () => {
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
  const c = make(s, { fetch: rewrite(s, isList, d => { d.files.push({ id: `new${n++}`, name: 'Another form', ownedByMe: true }); }) });
  await assert.rejects(c.connect('passphrase'), { code: 'forms', message: /kept changing/ });
  assert.equal(writes(s), before);
  assert.equal(await b.get('k0'), 'k0');
});

test('forms in the bin do not count, and a restored old version never wins', async () => {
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

test('a form holding something the user added is never put in the bin', async () => {
  const s = newSim(), db = await open(s);
  await db.put('other', 1); await db.put('k', 'old'); // 'k' last, so that erase would reach 'other' first
  const f = live(s).at(-1), own = { ...structuredClone(s.state.files[0].form.items[0]), title: 'Who is bringing cake?' }, refused = { code: 'forms', message: new RegExp(`"${f.name}".*"Who is bringing cake\\?"`) };
  f.form.items.push(own);
  const binned = () => s.state.files.filter(f => f.trashed).length, before = binned();
  await assert.rejects(db.delete('k'), refused);
  await assert.rejects(db.forget(f.name.slice(5, 29)), refused);
  await assert.rejects(db.erase(), refused);
  assert.equal(binned(), before, 'erase removes nothing at all if it has to refuse');
  assert.equal(await db.get('other'), 1);
  // A save still works, keeps the form, and says so.
  s.clock.advance(5000);
  assert.match((await db.put('k', 'new')).warning, refused.message);
  assert.equal(await db.get('k'), 'new');
  assert.ok(!f.trashed && f.form.items.includes(own));
  // Once the question is gone, the form can go too. Our own questions may be moved, retitled or unticked.
  f.form.items.pop(); f.form.items.reverse(); f.form.items[3].title = 'Edited'; f.form.isQuiz = false;
  await db.erase();
  assert.deepEqual(live(s), []);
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
  const forms429 = () => Response.json({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
  for (const [base, answer] of [[FORMS, forms429], ...TOO_FAST.map(a => [DRIVE, a])]) {
    assert.equal(await attempt(base, answer, 1), 'saved');
    assert.deepEqual(waits, [60_000]);
    assert.equal((await attempt(base, answer)).code, 'limit');
  }
  const drive403 = reason => () => Response.json({ error: { code: 403, message: `Because ${reason}`, errors: [{ domain: 'global', reason }] } }, { status: 403 });
  for (const [reason, code, message] of [['dailyLimitExceeded', 'limit', /no quota left/], ['insufficientPermissions', 'auth', /permission/], ['storageQuotaExceeded', 'forms', /Because storageQuotaExceeded/]]) {
    const e = await attempt(DRIVE, drive403(reason));
    assert.equal(e.code, code, reason); assert.match(e.message, message);
    assert.deepEqual(waits, [], `${reason} is not retried`);
  }
  // Forms words a missing permission in its own way.
  const missing = await attempt(FORMS, () => Response.json({ error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }, { status: 403 }));
  assert.equal(missing.code, 'auth'); assert.match(missing.message, /permission/);
  // The API was never switched on in the Cloud project.
  const off = await attempt(FORMS, () => Response.json({ error: { code: 403, message: 'Google Forms API has not been used', status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }, { status: 403 }));
  assert.equal(off.code, 'forms'); assert.match(off.message, /has not been used/);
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
    assert.ok(live(s).every(f => !f.form.published && !f.form.accepting), what);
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

test('a form list that is slow to show a save gives the right value or an error', async () => {
  for (const lag of [1000, 20_000, 50_000]) {
    const s = newSim(), db = await open(s);
    await db.put('k', 'old');
    s.clock.advance(60_000);
    const seen = [{ at: 0, files: structuredClone(s.state.files) }];
    // Each list shows the forms as they were `lag` milliseconds earlier.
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
