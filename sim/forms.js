// A stand-in for the Google Forms API, with the part of Google Drive that finds, renames and bins
// forms. Facts, links and open points are in docs/apis/forms.md. Where the documentation leaves a
// choice, this picks the one hardest on a connector and says ASSUMED. It knows only the requests
// and fields listed below and refuses the rest with a 400, so a wrong call fails loudly here.
import { createSim, rateLimit, realClock, reply, seeded } from './kit.js';

const FORM = 'application/vnd.google-apps.form', SHEET = 'application/vnd.google-apps.spreadsheet';
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STATUS = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 503: 'UNAVAILABLE' };

// Refusals are thrown as ready-made responses. Forms and Drive word theirs differently.
const refusal = (code, message, reason) => reply(code, { error: { code, message, status: STATUS[code] ?? 'UNKNOWN', ...(reason && { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] }) } });
const bad = message => { throw refusal(400, message); };
const driveError = (code, reason, message, domain = 'global') => reply(code, { error: { code, message, errors: [{ message, domain, reason }] } });
const driveBad = (reason, message) => { throw driveError(400, reason, message); };
// The documented ways Drive says "too fast".
export const TOO_FAST = [[403, 'userRateLimitExceeded'], [403, 'rateLimitExceeded'], [429, 'rateLimitExceeded']]
  .map(([code, reason]) => () => driveError(code, reason, 'Rate Limit Exceeded', 'usageLimits'));

// ---------- checking what was sent ----------
const int = v => Number.isInteger(v) && v >= 0 && v < 2 ** 31;
const text = v => typeof v === 'string';
const flag = v => typeof v === 'boolean';
const LOCATION = { index: int }, INFO = { title: text, description: text, documentTitle: text };
const ITEM = {
  itemId: text, title: text, description: text,
  questionItem: { question: {
    questionId: text, required: flag,
    grading: { pointValue: int, correctAnswers: { answers: [{ value: text }] }, whenRight: { text }, whenWrong: { text } },
    choiceQuestion: { type: v => ['RADIO', 'CHECKBOX', 'DROP_DOWN'].includes(v), options: [{ value: text }], shuffle: flag },
  } },
};
const BATCH = {
  includeFormInResponse: flag, writeControl: { requiredRevisionId: text },
  requests: [{
    updateSettings: { settings: { quizSettings: { isQuiz: flag } }, updateMask: text },
    updateFormInfo: { info: INFO, updateMask: text },
    createItem: { item: ITEM, location: LOCATION },
    deleteItem: { location: LOCATION },
  }],
};
const PUBLISH = { publishSettings: { publishState: { isPublished: flag, isAcceptingResponses: flag } }, updateMask: v => ['publish_state', 'publishState', '*'].includes(v) };

function check(value, shape, at = '') {
  const wrong = () => bad(`Invalid value at '${at}': ${JSON.stringify(value)}`);
  if (typeof shape === 'function') { if (!shape(value)) wrong(); return; }
  if (Array.isArray(shape)) { if (!Array.isArray(value)) wrong(); value.forEach((v, i) => check(v, shape[0], `${at}[${i}]`)); return; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) wrong();
  for (const [name, v] of Object.entries(value)) {
    if (!Object.hasOwn(shape, name)) bad(`Invalid JSON payload received. Unknown name "${name}"${at && ` at '${at}'`}: Cannot find field.`);
    check(v, shape[name], at ? `${at}.${name}` : name);
  }
}
function allow(query, ...names) {
  for (const name of query.keys()) if (!names.includes(name)) bad(`Invalid JSON payload received. Unknown name "${name}": Cannot bind query parameter.`);
}
function bodyOf(request) {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) bad('Send the body as application/json');
  try { return request.json(); } catch { return bad('Invalid JSON payload received.'); }
}

// ASSUMED: text is kept as sent except for spaces at the ends, and can't be blank or hold a line break.
function label(value, what) {
  const clean = value?.trim();
  if (!clean) bad(`${what} cannot be empty.`);
  if (/[\r\n]/.test(clean)) bad(`${what} cannot contain newlines.`);
  return clean;
}

// ---------- the state ----------
const form = (title, more) => ({ title, isQuiz: false, items: [], published: false, accepting: false, revision: 1, ...more });
const file = (id, name, mimeType, now, more) => ({ id, name, mimeType, byApp: true, ownedByMe: true, trashed: false, appProperties: {}, createdTime: now, ...more });
const ownQuestion = (n, title, options, correct) => ({ itemId: `0000000${n}`, title, questionItem: { question: {
  questionId: `1000000${n}`, grading: { pointValue: 1, correctAnswers: { answers: [{ value: correct }] } }, choiceQuestion: { type: 'RADIO', options: options.map(value => ({ value })) },
} } });
const firstState = now => ({ made: 0, files: [
  // The user's own quiz, which this app is not allowed to see.
  file('myOwnPubQuiz', 'Pub quiz', FORM, now - 90 * DAY, { byApp: false, form: form('Pub quiz', { isQuiz: true, published: true, accepting: true, items: [ownQuestion(1, 'Capital of Peru?', ['Lima', 'Quito'], 'Lima')] }) }),
  // What the Sheets connector makes. Both connectors share one permission, so this app does see it.
  file('wwdbSpreadsheet', "World's Worst Database", SHEET, now - 30 * DAY, { appProperties: { wwdb: '1' } }),
] });

// The documentation doesn't say what ids look like, so a connector must not rely on this.
const newId = random => Math.floor(random() * 2 ** 32).toString(16).padStart(8, '0');

// Each step changes a copy of the form. If one throws, the copy is thrown away.
const STEPS = {
  updateSettings(f, { settings = {}, updateMask }) {
    if (!['*', 'quizSettings', 'quizSettings.isQuiz', 'quiz_settings.is_quiz'].includes(updateMask)) bad(`Invalid updateMask: ${updateMask}`);
    f.isQuiz = settings.quizSettings?.isQuiz ?? false;
    if (!f.isQuiz) for (const item of f.items) delete item.questionItem?.question.grading; // "all question Grading is deleted"
  },
  updateFormInfo(f, { info = {}, updateMask = '' }) {
    const fields = updateMask === '*' ? ['title', 'description'] : updateMask.split(',').filter(Boolean);
    if (!fields.length) bad('At least one field must be listed in updateMask.');
    for (const field of fields) {
      if (!['title', 'description'].includes(field)) bad(`${field} cannot be modified by a batchUpdate request.`);
      f[field] = field === 'title' ? label(info.title, 'A form title') : info.description ?? '';
    }
  },
  createItem(f, { item, location }, random) {
    if (!item || !location) bad('createItem needs an item and a location.');
    const index = location.index ?? 0;
    if (index > f.items.length) bad(`location.index ${index} is not valid. The form has ${f.items.length} items.`);
    const made = structuredClone(item), question = made.questionItem?.question, used = new Set(f.items.flatMap(i => [i.itemId, i.questionItem?.question.questionId]));
    if (!question) bad('This simulator only makes questions.');
    made.title = label(item.title, 'A question title');
    readQuestion(question, f.isQuiz);
    made.itemId ??= newId(random); question.questionId ??= newId(random);
    if (used.has(made.itemId) || used.has(question.questionId)) bad('That ID is already used in the form.');
    f.items.splice(index, 0, made);
    // "Up to 300 pieces of content" is official, 2,000 options is not. ASSUMED enforced, both.
    if (f.items.length > 300) bad('A form can hold up to 300 items.');
    if (f.items.reduce((n, i) => n + (i.questionItem?.question.choiceQuestion.options.length ?? 0), 0) > 2000) bad('A form can hold up to 2000 options.');
    return { createItem: { itemId: made.itemId, questionId: [question.questionId] } };
  },
  deleteItem(f, { location }) {
    if (!location) bad('deleteItem needs a location.');
    if (!f.items[location.index ?? 0]) bad(`No item at index ${location.index ?? 0}.`);
    f.items.splice(location.index ?? 0, 1);
  },
};

function readQuestion({ choiceQuestion: choice, grading }, isQuiz) {
  if (!choice?.type || !choice.options?.length) bad('A choice question needs a type and options.');
  for (const o of choice.options) o.value = label(o.value, 'An option');
  // ASSUMED: options that look the same are refused.
  if (new Set(choice.options.map(o => o.value.toLowerCase())).size < choice.options.length) bad('Options cannot be duplicated.');
  if (!grading) return;
  if (!isQuiz) bad('Grading can only be set on a quiz.'); // ASSUMED
  if (grading.pointValue === undefined) bad('grading.pointValue is required.');
  const right = grading.correctAnswers?.answers?.map(a => a.value?.trim()) ?? [];
  // ASSUMED: "Required. The answer key" means at least one answer, each a different option.
  if (!right.length) bad('A graded question needs at least one correct answer.');
  if (right.some(v => !choice.options.some(o => o.value === v))) bad('A correct answer is not one of the options.');
  if (new Set(right).size < right.length) bad('A correct answer is given twice.');
  grading.correctAnswers.answers = right.map(value => ({ value }));
}

// ---------- answers ----------
// ASSUMED: false, zero, empty text and empty lists are left out, but an empty object stays.
const tidy = v => Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== false && x !== 0 && x !== '' && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, tidy(x)])) : v;
// ASSUMED: correct answers come back in another order than they were sent. Here it is Z to A.
const reordered = answers => [...answers].sort((a, b) => a.value < b.value ? 1 : -1);
function showItem(item) {
  const shown = structuredClone(item), grading = shown.questionItem?.question.grading;
  if (grading) grading.correctAnswers.answers = reordered(grading.correctAnswers.answers);
  return shown;
}
const publishSettings = f => ({ publishState: { isPublished: f.published, isAcceptingResponses: f.accepting } });
const showForm = ({ id, name, form: f }) => tidy({
  formId: id, info: { title: f.title, description: f.description, documentTitle: name }, settings: { quizSettings: f.isQuiz ? { isQuiz: true } : undefined },
  revisionId: revisionOf(f), responderUri: `https://docs.google.com/forms/d/e/${id}/viewform`, items: f.items.map(showItem), publishSettings: publishSettings(f),
});
const revisionOf = f => String(f.revision).padStart(8, '0');

// Field masks, such as nextPageToken,files(id,name).
const FILE_FIELDS = { kind: {}, id: {}, name: {}, mimeType: {}, trashed: {}, ownedByMe: {}, createdTime: {}, appProperties: {} };
const LIST_FIELDS = { kind: {}, nextPageToken: {}, incompleteSearch: {}, files: FILE_FIELDS };
function pick(value, mask, known) {
  let at = 0;
  const wrong = () => driveBad('invalidParameter', `Invalid field selection ${mask}`);
  const list = shape => {
    const into = {};
    do {
      const name = /^\w+/.exec(mask.slice(at))?.[0];
      if (!name || !Object.hasOwn(shape, name)) wrong();
      at += name.length;
      into[name] = {};
      if (mask[at] === '(') { at++; into[name] = list(shape[name]); if (mask[at++] !== ')') wrong(); }
    } while (mask[at] === ',' && ++at);
    return into;
  };
  const tree = list(known);
  if (at !== mask.length) wrong();
  const keep = (v, t) => Array.isArray(v) ? v.map(x => keep(x, t)) : !Object.keys(t).length ? v
    : Object.fromEntries(Object.keys(t).filter(k => v[k] !== undefined).map(k => [k, keep(v[k], t[k])]));
  return keep(value, tree);
}

// Drive's search language, for the terms this app could need, joined with "and".
function parseSearch(q) {
  const TERM = /\s*(?:(trashed)\s*(!?=)\s*(true|false)|(name|mimeType)\s*(!?=)\s*'((?:\\.|[^'\\])*)'|('me' in owners)|appProperties\s+has\s*\{\s*key\s*=\s*'((?:\\.|[^'\\])*)'\s+and\s+value\s*=\s*'((?:\\.|[^'\\])*)'\s*\})\s*(and\s+|$)/y;
  const plain = s => s.replace(/\\(.)/g, '$1'), tests = [];
  for (let more = Boolean(q); more;) {
    const m = TERM.exec(q);
    if (!m) driveBad('invalid', 'Invalid Value');
    const [, trashed, sign, wanted, field, sign2, value, mine, key, held, next] = m;
    if (trashed) tests.push(f => (f.trashed === (wanted === 'true')) === (sign === '='));
    else if (field) tests.push(f => (f[field] === plain(value)) === (sign2 === '='));
    else if (mine) tests.push(f => f.ownedByMe);
    else tests.push(f => f.appProperties[plain(key)] === plain(held));
    more = Boolean(next);
  }
  return f => tests.every(test => test(f));
}

// ---------- the simulator ----------
// `limits` may be lowered in tests.
export function formsSim({ clock = realClock, state = firstState(clock.now()), limits = {} } = {}) {
  const { readsPerMinute = 390, writesPerMinute = 150 } = limits;
  const reads = rateLimit(clock, readsPerMinute, MINUTE), writes = rateLimit(clock, writesPerMinute, MINUTE);
  const random = () => seeded(++state.made);
  const visible = id => state.files.find(f => f.byApp && f.id === id);

  function forms(request) {
    const { method, path, query } = request, [, id, action] = /^\/v1\/forms(?:\/([\w-]+)(?::(\w+))?)?$/.exec(path) ?? [];
    if (!(method === 'GET' ? reads : writes).take()) throw refusal(429, `Quota exceeded for quota metric '${method === 'GET' ? 'Read' : 'Write'} requests' of service 'forms.googleapis.com'.`, 'RATE_LIMIT_EXCEEDED');
    if (path === '/v1/forms' && method === 'POST') {
      allow(query, 'unpublished');
      const body = bodyOf(request);
      check(body, { info: INFO });
      if (body.info?.description !== undefined) bad('Only info.title can be set when creating a form. To add items and change settings, use batchUpdate.');
      const title = label(body.info?.title, 'A form title'), r = random(), open = query.get('unpublished') !== 'true';
      // Without a documentTitle, the name in Drive is ASSUMED to be unhelpful.
      const made = file('1' + Array.from({ length: 43 }, () => LETTERS[Math.floor(r() * 64)]).join(''), body.info.documentTitle ?? 'Untitled form', FORM, clock.now(), { form: form(title, { published: open, accepting: open }) });
      state.files.push(made);
      return reply(200, showForm(made));
    }
    const found = () => { const f = visible(id); return f?.form ? f : (() => { throw refusal(404, 'Requested entity was not found.'); })(); };
    if (id && !action && method === 'GET') { allow(query); return reply(200, showForm(found())); }
    if (method !== 'POST') throw refusal(404, 'Not found');
    allow(query);
    if (action === 'setPublishSettings') {
      const body = bodyOf(request), f = found().form;
      check(body, PUBLISH);
      const { isPublished, isAcceptingResponses } = body.publishSettings?.publishState ?? {};
      if (isPublished === undefined || isAcceptingResponses === undefined) bad('Both isPublished and isAcceptingResponses must be set.');
      if (isAcceptingResponses && !isPublished) bad('A form cannot accept responses while it is unpublished.');
      Object.assign(f, { published: isPublished, accepting: isAcceptingResponses });
      return reply(200, tidy({ formId: id, publishSettings: publishSettings(f) }));
    }
    if (action === 'batchUpdate') {
      const body = bodyOf(request), target = found();
      check(body, BATCH);
      if (!body.requests?.length) bad('Must specify at least one request.');
      if (body.writeControl?.requiredRevisionId && body.writeControl.requiredRevisionId !== revisionOf(target.form)) bad('The required revision ID is not the latest revision.');
      const next = structuredClone(target.form), r = random(); // the original stays until every step has worked
      const replies = body.requests.map((step, i) => {
        const [kind, ...others] = Object.keys(step);
        if (!kind || others.length) bad(`Invalid value at 'requests[${i}]': exactly one kind of request must be set.`);
        return STEPS[kind](next, step[kind], r) ?? {};
      });
      next.revision++;
      target.form = next;
      return reply(200, { replies, writeControl: { requiredRevisionId: revisionOf(next) }, ...(body.includeFormInResponse && { form: showForm(target) }) });
    }
    throw refusal(404, 'Not found');
  }

  function drive(request) {
    const { method, path, query } = request, id = path.split('/')[4];
    const show = f => ({ kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed, ownedByMe: f.ownedByMe, createdTime: new Date(f.createdTime).toISOString(), appProperties: f.appProperties });
    const USUAL = 'kind,id,name,mimeType';
    if (!id) {
      if (method !== 'GET') driveBad('badRequest', 'This simulator makes forms through the Forms API only.');
      allow(query, 'q', 'fields', 'pageSize', 'pageToken', 'spaces');
      const size = Number(query.get('pageSize') ?? 100);
      if (!Number.isInteger(size) || size < 1) driveBad('invalidParameter', `Invalid value '${query.get('pageSize')}' for pageSize.`);
      const all = state.files.filter(f => f.byApp).filter(parseSearch(query.get('q')));
      const { items, nextPageToken } = page(all, query, Math.min(size, 1000));
      return reply(200, pick({ kind: 'drive#fileList', incompleteSearch: false, nextPageToken, files: items.map(show) }, query.get('fields') ?? `kind,incompleteSearch,nextPageToken,files(${USUAL})`, LIST_FIELDS));
    }
    allow(query, 'fields');
    const found = visible(id);
    if (!found) throw driveError(404, 'notFound', `File not found: ${id}.`);
    if (method === 'DELETE') { state.files.splice(state.files.indexOf(found), 1); return reply(204); }
    if (method === 'PATCH') {
      const body = bodyOf(request);
      check(body, { name: text, trashed: flag });
      Object.assign(found, body);
    } else if (method !== 'GET') throw refusal(404, 'Not found');
    return reply(200, pick(show(found), query.get('fields') ?? USUAL, FILE_FIELDS));
  }

  const sim = createSim({
    name: 'Google Forms', serves: ['https://forms.googleapis.com/v1/'], state, clock, onState: next => { state = next; },
    async route(request, sim) {
      const onDrive = request.url.hostname === 'www.googleapis.com';
      try {
        if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) throw onDrive ? driveError(401, 'authError', 'Invalid Credentials') : refusal(401, 'Request had invalid authentication credentials.');
        // Neither page shows this error. ASSUMED to be Google's usual wording.
        if (!sim.scopes.includes('https://www.googleapis.com/auth/drive.file')) throw onDrive ? driveError(403, 'insufficientPermissions', 'Insufficient Permission') : refusal(403, 'Request had insufficient authentication scopes.', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
        if (!onDrive) return forms(request);
        if (/^\/drive\/v3\/files(\/[\w-]+)?$/.test(request.path)) return drive(request);
        throw refusal(404, 'Not found');
      } catch (e) { if (e instanceof Response) return e; throw e; }
    },
    refuse: status => status === 403 ? TOO_FAST[0]() : refusal(status, status === 429 ? 'Quota exceeded.' : 'Simulated trouble'),
    view: s => s.files.filter(f => f.form && f.byApp && !f.trashed).map(f => ({ id: f.id, name: f.name, kind: 'form', items: f.form.items.map(describe) })),
    tamper(s, kind, id) {
      const f = s.files.find(f => f.id === id && f.byApp && !f.trashed)?.form;
      if (!f?.items.length) return false;
      const at = f.items.length >> 1, item = f.items[at];
      if (kind === 'remove') f.items.splice(at, 1);
      else if (kind === 'move') {
        if (f.items.length < 2) return false;
        const to = at ? at - 1 : 1;
        [f.items[at], f.items[to]] = [f.items[to], item];
      } else if (kind === 'edit') { // ticks one more answer, or unticks one if all are ticked
        const { grading, choiceQuestion } = item.questionItem?.question ?? {}, right = grading?.correctAnswers.answers;
        if (!right) return false;
        const other = choiceQuestion.options.find(o => !right.some(a => a.value === o.value));
        if (other) right.push({ value: other.value }); else right.pop();
      } else return false;
      f.revision++;
      return true;
    },
  });
  sim.scopes = ['https://www.googleapis.com/auth/drive.file']; // what the user agreed to. Empty it to act out an unticked box
  // Google Sheets uses Drive as well. So of Drive's addresses, this answers only searches for forms and the forms it holds.
  const { matches } = sim;
  sim.matches = address => {
    if (matches(address)) return true;
    const url = new URL(address), [, id] = /^\/drive\/v3\/files(?:\/([\w-]+))?$/.exec(url.pathname) ?? [null, null];
    if (url.origin !== 'https://www.googleapis.com' || id === null) return false;
    return id === undefined ? (url.searchParams.get('q') ?? '').includes(`'${FORM}'`) : state.files.some(f => f.id === id && f.form);
  };
  return sim;
}

// One line per question, with a cross for every answer marked correct.
function describe({ title, questionItem }) {
  const { grading, choiceQuestion } = questionItem.question, right = grading?.correctAnswers.answers.map(a => a.value) ?? [];
  return `${title} ${choiceQuestion.options.map(o => `[${right.includes(o.value) ? 'x' : ' '}] ${o.value}`).join(' ')}`;
}

// "The service may return fewer than this value": the first page is at most half full, and the
// second is empty if there is more than one page can hold.
function page(all, query, size) {
  const asked = [...query].filter(([k]) => k !== 'pageToken').map(String).sort().join('&');
  const token = query.get('pageToken');
  let from = 0, number = 1;
  if (token !== null) {
    let given;
    try { given = JSON.parse(decodeURIComponent(token)); } catch { driveBad('invalid', 'Invalid Value'); }
    if (given.asked !== asked) driveBad('invalid', 'Invalid Value');
    ({ from, number } = given);
  }
  const count = number === 1 && all.length > 1 ? Math.min(size, Math.ceil(all.length / 2)) : number === 2 && all.length > size ? 0 : size;
  const to = from + count;
  return { items: all.slice(from, to), nextPageToken: to < all.length ? encodeURIComponent(JSON.stringify({ from: to, number: number + 1, asked })) : undefined };
}
