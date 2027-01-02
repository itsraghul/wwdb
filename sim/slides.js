// A stand-in for the Google Slides API, with the part of Google Drive that finds, renames and bins
// presentations. Facts, links and open points are in docs/apis/slides.md. Where the documentation
// leaves a choice, this picks the one hardest on a connector and says ASSUMED. It knows only the
// requests and fields listed below and refuses the rest with a 400, so a wrong call fails loudly here.
import { createSim, rateLimit, realClock, reply, seeded } from './kit.js';

const DECK = 'application/vnd.google-apps.presentation', SHEET = 'application/vnd.google-apps.spreadsheet', FORM = 'application/vnd.google-apps.form';
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const EMU = { EMU: 1, PT: 12_700 }, BASE = 3_000_000, DRIFT = 100;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STATUS = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 503: 'UNAVAILABLE' };
// Every value of shapeType, except CUSTOM and TYPE_UNSPECIFIED, which are ASSUMED to be refused.
const TYPES = new Set(`TEXT_BOX RECTANGLE ROUND_RECTANGLE ELLIPSE ARC BENT_ARROW BENT_UP_ARROW BEVEL BLOCK_ARC BRACE_PAIR BRACKET_PAIR CAN
  CHEVRON CHORD CLOUD CORNER CUBE CURVED_DOWN_ARROW CURVED_LEFT_ARROW CURVED_RIGHT_ARROW CURVED_UP_ARROW DECAGON DIAGONAL_STRIPE DIAMOND
  DODECAGON DONUT DOUBLE_WAVE DOWN_ARROW DOWN_ARROW_CALLOUT FOLDED_CORNER FRAME HALF_FRAME HEART HEPTAGON HEXAGON HOME_PLATE
  HORIZONTAL_SCROLL IRREGULAR_SEAL_1 IRREGULAR_SEAL_2 LEFT_ARROW LEFT_ARROW_CALLOUT LEFT_BRACE LEFT_BRACKET LEFT_RIGHT_ARROW
  LEFT_RIGHT_ARROW_CALLOUT LEFT_RIGHT_UP_ARROW LEFT_UP_ARROW LIGHTNING_BOLT MATH_DIVIDE MATH_EQUAL MATH_MINUS MATH_MULTIPLY MATH_NOT_EQUAL
  MATH_PLUS MOON NO_SMOKING NOTCHED_RIGHT_ARROW OCTAGON PARALLELOGRAM PENTAGON PIE PLAQUE PLUS QUAD_ARROW QUAD_ARROW_CALLOUT RIBBON RIBBON_2
  RIGHT_ARROW RIGHT_ARROW_CALLOUT RIGHT_BRACE RIGHT_BRACKET ROUND_1_RECTANGLE ROUND_2_DIAGONAL_RECTANGLE ROUND_2_SAME_RECTANGLE
  RIGHT_TRIANGLE SMILEY_FACE SNIP_1_RECTANGLE SNIP_2_DIAGONAL_RECTANGLE SNIP_2_SAME_RECTANGLE SNIP_ROUND_RECTANGLE STAR_10 STAR_12 STAR_16
  STAR_24 STAR_32 STAR_4 STAR_5 STAR_6 STAR_7 STAR_8 STRIPED_RIGHT_ARROW SUN TRAPEZOID TRIANGLE UP_ARROW UP_ARROW_CALLOUT UP_DOWN_ARROW
  UTURN_ARROW VERTICAL_SCROLL WAVE WEDGE_ELLIPSE_CALLOUT WEDGE_RECTANGLE_CALLOUT WEDGE_ROUND_RECTANGLE_CALLOUT FLOW_CHART_ALTERNATE_PROCESS
  FLOW_CHART_COLLATE FLOW_CHART_CONNECTOR FLOW_CHART_DECISION FLOW_CHART_DELAY FLOW_CHART_DISPLAY FLOW_CHART_DOCUMENT FLOW_CHART_EXTRACT
  FLOW_CHART_INPUT_OUTPUT FLOW_CHART_INTERNAL_STORAGE FLOW_CHART_MAGNETIC_DISK FLOW_CHART_MAGNETIC_DRUM FLOW_CHART_MAGNETIC_TAPE
  FLOW_CHART_MANUAL_INPUT FLOW_CHART_MANUAL_OPERATION FLOW_CHART_MERGE FLOW_CHART_MULTIDOCUMENT FLOW_CHART_OFFLINE_STORAGE
  FLOW_CHART_OFFPAGE_CONNECTOR FLOW_CHART_ONLINE_STORAGE FLOW_CHART_OR FLOW_CHART_PREDEFINED_PROCESS FLOW_CHART_PREPARATION FLOW_CHART_PROCESS
  FLOW_CHART_PUNCHED_CARD FLOW_CHART_PUNCHED_TAPE FLOW_CHART_SORT FLOW_CHART_SUMMING_JUNCTION FLOW_CHART_TERMINATOR ARROW_EAST
  ARROW_NORTH_EAST ARROW_NORTH SPEECH STARBURST TEARDROP ELLIPSE_RIBBON ELLIPSE_RIBBON_2 CLOUD_CALLOUT`.split(/\s+/));

// Refusals are thrown as ready-made responses. Slides and Drive word theirs differently.
const refusal = (code, message, reason) => reply(code, { error: { code, message, status: STATUS[code] ?? 'UNKNOWN', ...(reason && { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] }) } });
const bad = message => { throw refusal(400, message); };
const driveError = (code, reason, message, domain = 'global') => reply(code, { error: { code, message, errors: [{ message, domain, reason }] } });
const driveBad = (reason, message) => { throw driveError(400, reason, message); };
// The documented ways Drive says "too fast".
export const TOO_FAST = [[403, 'userRateLimitExceeded'], [403, 'rateLimitExceeded'], [429, 'rateLimitExceeded']]
  .map(([code, reason]) => () => driveError(code, reason, 'Rate Limit Exceeded', 'usageLimits'));

// ---------- checking what was sent ----------
const number = v => typeof v === 'number' && Number.isFinite(v);
const fraction = v => number(v) && v >= 0 && v <= 1;
const int = v => Number.isInteger(v) && v >= 0 && v < 2 ** 31;
const text = v => typeof v === 'string';
const flag = v => typeof v === 'boolean';
const unit = v => Object.hasOwn(EMU, v);
const shapeType = v => TYPES.has(v);
const objectId = v => text(v) && /^[a-zA-Z0-9_][a-zA-Z0-9_:-]{4,49}$/.test(v);
const LENGTH = { magnitude: number, unit };
const BATCH = {
  writeControl: { requiredRevisionId: text },
  requests: [{
    createSlide: { objectId, insertionIndex: int, slideLayoutReference: { predefinedLayout: v => v === 'BLANK' } },
    createShape: { objectId, shapeType, elementProperties: {
      pageObjectId: text, size: { width: LENGTH, height: LENGTH },
      transform: { scaleX: number, scaleY: number, shearX: number, shearY: number, translateX: number, translateY: number, unit },
    } },
    updateShapeProperties: { objectId: text, fields: text, shapeProperties: { shapeBackgroundFill: { solidFill: { alpha: fraction, color: { rgbColor: { red: fraction, green: fraction, blue: fraction } } } } } },
    deleteObject: { objectId: text },
  }],
};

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

// ---------- the state ----------
// Elements are kept the way the API shows them, before zeros and defaults are left out.
const placeholder = (objectId, type) => ({ objectId, size: square(), transform: { scaleX: 1, scaleY: 0.5, translateX: 300_000, translateY: 700_000, unit: 'EMU' }, shape: { shapeType: 'TEXT_BOX', placeholder: { type }, shapeProperties: {} } });
const square = () => ({ width: { magnitude: BASE, unit: 'EMU' }, height: { magnitude: BASE, unit: 'EMU' } });
const slide = (objectId, pageElements = []) => ({ objectId, pageElements, notes: '' });
// ASSUMED: a new presentation has a title slide with two empty placeholders.
const deck = (slides = [slide('first', [placeholder('first_0', 'CENTERED_TITLE'), placeholder('first_1', 'SUBTITLE')])]) => ({ slides, comments: [], revision: 1 });
const file = (id, name, mimeType, now, more) => ({ id, name, mimeType, byApp: true, ownedByMe: true, trashed: false, appProperties: {}, createdTime: now, ...more });
const words = (objectId, content) => ({ objectId, size: square(), transform: { scaleX: 1, scaleY: 1, translateX: 500_000, translateY: 500_000, unit: 'EMU' }, shape: {
  shapeType: 'TEXT_BOX', shapeProperties: { shapeBackgroundFill: { propertyState: 'NOT_RENDERED' } }, text: { textElements: [{ endIndex: content.length + 1, paragraphMarker: {} }, { endIndex: content.length + 1, textRun: { content: `${content}\n` } }] },
} });
const firstState = now => ({ made: 0, files: [
  // The user's own deck, which this app is not allowed to see.
  file('myOwnDeckAboutCats', 'Cats, a history', DECK, now - 90 * DAY, { byApp: false, deck: deck([slide('cats1', [words('cats1_0', 'Chapter one: naps')])]) }),
  // One that the user opened with the app once, so it can see it.
  file('bestManSpeech', 'Best man speech', DECK, now - 60 * DAY, { deck: deck([slide('speech1', [words('speech1_0', 'Do not mention Goa')])]) }),
  // What the Sheets and Forms connectors make. All three share one permission.
  file('wwdbSpreadsheet', "World's Worst Database", SHEET, now - 30 * DAY, { appProperties: { wwdb: '1' } }),
  file('wwdbForm', 'WWDB cover 00000000', FORM, now - 30 * DAY),
] });

const idsIn = d => new Set(d.slides.flatMap(s => [s.objectId, ...s.pageElements.map(e => e.objectId)]));
const emptied = s => { if (!s.slides.length) bad('A presentation must have at least one slide.'); }; // ASSUMED

// Each step changes a copy of the presentation. If one throws, the copy is thrown away.
const STEPS = {
  createSlide(d, { objectId: id, insertionIndex = d.slides.length }, random) {
    const made = newId(d, id, random);
    if (insertionIndex > d.slides.length) bad(`The insertion index ${insertionIndex} is not valid. There are ${d.slides.length} slides.`);
    // ASSUMED: the blank layout gives each slide an empty slide number.
    d.slides.splice(insertionIndex, 0, slide(made, [placeholder(newId(d, undefined, random), 'SLIDE_NUMBER')]));
    return { createSlide: { objectId: made } };
  },
  createShape(d, { objectId: id, shapeType, elementProperties: { pageObjectId, size, transform } = {} }, random) {
    const page = d.slides.find(s => s.objectId === pageObjectId), made = newId(d, id, random);
    if (!page) bad(`The object (${pageObjectId}) could not be found.`);
    if (!shapeType) bad('A shape type is required.');
    const { scaleX = 0, scaleY = 0, shearX = 0, shearY = 0, translateX = 0, translateY = 0 } = transform ?? {};
    if (!transform?.unit || !(scaleX > 0) || !(scaleY > 0) || shearX || shearY) bad('This simulator needs a transform with a unit, a scale above zero and no shearing.');
    const side = which => { const { magnitude = 0, unit: u } = size?.[which] ?? {}; if (!u || magnitude <= 0) bad(`size.${which} needs a magnitude above zero and a unit.`); return magnitude * EMU[u]; };
    // ASSUMED: the size turns into a fixed square with a rounded scale, and the position moves a little.
    const round = x => Math.round(x * 1e4) / 1e4, moved = x => Math.round(x * EMU[transform.unit]) + Math.round((random() * 2 - 1) * DRIFT);
    page.pageElements.push({ objectId: made, size: square(),
      transform: { scaleX: round(side('width') * scaleX / BASE), scaleY: round(side('height') * scaleY / BASE), translateX: moved(translateX), translateY: moved(translateY), unit: 'EMU' },
      shape: { shapeType, shapeProperties: { shapeBackgroundFill: { solidFill: { color: { themeColor: 'LIGHT2' } } }, outline: { outlineFill: { solidFill: { color: { themeColor: 'DARK2' } } }, weight: { magnitude: 9525, unit: 'EMU' } } } } });
    return { createShape: { objectId: made } };
  },
  updateShapeProperties(d, { objectId: id, fields, shapeProperties = {} }) {
    const shape = d.slides.flatMap(s => s.pageElements).find(e => e.objectId === id)?.shape;
    if (!shape) bad(`The object (${id}) could not be found.`);
    if (fields !== 'shapeBackgroundFill.solidFill.color') bad(fields ? `This simulator cannot update ${fields}.` : 'At least one field must be listed in fields.');
    const rgb = shapeProperties.shapeBackgroundFill?.solidFill?.color?.rgbColor;
    if (!rgb) bad('A colour is required.');
    const kept = (c = 0) => Math.fround(Math.round(c * 255) / 255); // ASSUMED: an 8-bit value, shown as a 32-bit float
    shape.shapeProperties.shapeBackgroundFill = { solidFill: { color: { rgbColor: { red: kept(rgb.red), green: kept(rgb.green), blue: kept(rgb.blue) } }, alpha: 1 } };
  },
  deleteObject(d, { objectId: id }) {
    if (!idsIn(d).has(id)) bad(`The object (${id}) could not be found.`);
    d.slides = d.slides.filter(s => s.objectId !== id);
    emptied(d);
    for (const s of d.slides) s.pageElements = s.pageElements.filter(e => e.objectId !== id);
  },
};
function newId(d, wanted, random) {
  const id = wanted ?? `g${Math.floor(random() * 2 ** 40).toString(16)}_0_0`;
  if (idsIn(d).has(id)) bad(`The object ID (${id}) should be unique among all pages and page elements in the presentation.`);
  return id;
}

// ---------- answers ----------
// ASSUMED: false, zero, empty text and empty lists are left out, but an empty object stays.
const tidy = v => Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== undefined && x !== false && x !== 0 && x !== '' && x !== 'RENDERED' && !(k === 'alpha' && x === 1) && !(Array.isArray(x) && !x.length)).map(([k, x]) => [k, tidy(x)])) : v;
const revisionOf = d => `rev-${d.revision}`;
const showDeck = ({ id, name, deck: d }, comments = false) => tidy({
  presentationId: id, title: name, locale: 'en', revisionId: revisionOf(d),
  pageSize: { width: { magnitude: 9_144_000, unit: 'EMU' }, height: { magnitude: 5_143_500, unit: 'EMU' } },
  slides: d.slides.map(s => ({ objectId: s.objectId, pageElements: s.pageElements, pageProperties: { pageBackgroundFill: s.background ?? { propertyState: 'INHERIT' } }, slideProperties: {
    layoutObjectId: 'blank', masterObjectId: 'master',
    notesPage: { objectId: `${s.objectId}:notes`, pageType: 'NOTES', pageElements: [{ ...words(`${s.objectId}:notes1`, s.notes), ...(!s.notes && { shape: { shapeType: 'TEXT_BOX', placeholder: { type: 'BODY' }, shapeProperties: {} } }) }] },
  } })),
  masters: [{ objectId: 'master', pageType: 'MASTER' }], layouts: [{ objectId: 'blank', pageType: 'LAYOUT' }],
  comments: comments ? d.comments : undefined,
});

// Field masks, such as nextPageToken,files(id,name) or slides.pageElements. `true` allows anything below.
const FILE_FIELDS = { kind: true, id: true, name: true, mimeType: true, trashed: true, ownedByMe: true, createdTime: true, appProperties: true };
const LIST_FIELDS = { kind: true, nextPageToken: true, incompleteSearch: true, files: FILE_FIELDS };
const PAGE_FIELDS = { objectId: true, pageType: true, pageElements: true, pageProperties: { pageBackgroundFill: true, colorScheme: true } };
const DECK_FIELDS = { presentationId: true, title: true, locale: true, revisionId: true, pageSize: true, comments: true, masters: PAGE_FIELDS, layouts: PAGE_FIELDS,
  slides: { ...PAGE_FIELDS, slideProperties: { layoutObjectId: true, masterObjectId: true, isSkipped: true, notesPage: PAGE_FIELDS } } };
function pick(value, mask, known, wrong) {
  let at = 0;
  const refuse = () => wrong(`Invalid field selection ${mask}`);
  const list = shape => {
    const into = {};
    do {
      const name = /^\w+/.exec(mask.slice(at))?.[0];
      if (!name || (shape !== true && !Object.hasOwn(shape, name))) refuse();
      at += name.length;
      const below = shape === true ? true : shape[name];
      into[name] = {};
      if (mask[at] === '(') { at++; into[name] = list(below); if (mask[at++] !== ')') refuse(); }
      else if (mask[at] === '.' || mask[at] === '/') { at++; into[name] = one(below); }
    } while (mask[at] === ',' && ++at);
    return into;
  };
  const one = shape => {
    const name = /^\w+/.exec(mask.slice(at))?.[0];
    if (!name || (shape !== true && !Object.hasOwn(shape, name))) refuse();
    at += name.length;
    const below = shape === true ? true : shape[name];
    if (mask[at] === '(') { at++; const inner = list(below); if (mask[at++] !== ')') refuse(); return { [name]: inner }; }
    if (mask[at] === '.' || mask[at] === '/') { at++; return { [name]: one(below) }; }
    return { [name]: {} };
  };
  const tree = list(known);
  if (at !== mask.length) refuse();
  const keep = (v, t) => Array.isArray(v) ? v.map(x => keep(x, t)) : !Object.keys(t).length || !v || typeof v !== 'object' ? v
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
export function slidesSim({ clock = realClock, state = firstState(clock.now()), limits = {} } = {}) {
  const { readsPerMinute = 600, writesPerMinute = 60 } = limits;
  const reads = rateLimit(clock, readsPerMinute, MINUTE), writes = rateLimit(clock, writesPerMinute, MINUTE);
  const random = () => seeded(++state.made);
  const visible = id => state.files.find(f => f.byApp && f.id === id);

  function slides(request) {
    const { method, path, query } = request, [, id, action] = /^\/v1\/presentations(?:\/([\w-]+)(?::(\w+))?)?$/.exec(path) ?? [];
    if (!(method === 'GET' ? reads : writes).take()) throw refusal(429, `Quota exceeded for quota metric '${method === 'GET' ? 'Read' : 'Write'} requests' of service 'slides.googleapis.com'.`, 'RATE_LIMIT_EXCEEDED');
    if (path === '/v1/presentations' && method === 'POST') {
      allow(query);
      const { title, ...rest } = bodyOf(request), r = random();
      // Google ignores the rest. Refusing it shows that a connector counted on something that won't happen.
      if (Object.keys(rest).length) bad('Only the title is used when creating a presentation.');
      if (!text(title) || !title) bad('A title is needed here, or the presentation would be "Untitled presentation".');
      // ASSUMED: the title is also the name in Drive. Tests act out the other case.
      const made = file('1' + Array.from({ length: 43 }, () => LETTERS[Math.floor(r() * 64)]).join(''), title, DECK, clock.now(), { deck: deck() });
      state.files.push(made);
      return reply(200, showDeck(made));
    }
    const found = () => { const f = visible(id); if (!f?.deck) throw refusal(404, 'Requested entity was not found.'); return f; };
    if (id && !action && method === 'GET') {
      allow(query, 'fields', 'commentsViewMode');
      const mode = query.get('commentsViewMode') ?? 'COMMENTS_VIEW_MODE_OMITTED';
      if (!/^COMMENTS_VIEW_MODE_(UNSPECIFIED|DEFAULT_FOR_CURRENT_ACCESS|OMITTED|INCLUDED)$/.test(mode)) bad(`Invalid value at 'comments_view_mode': ${mode}`);
      const shown = showDeck(found(), /ACCESS$|INCLUDED$/.test(mode));
      return reply(200, query.has('fields') ? pick(shown, query.get('fields'), DECK_FIELDS, bad) : shown);
    }
    if (action !== 'batchUpdate' || method !== 'POST') throw refusal(404, 'Not found');
    allow(query);
    const body = bodyOf(request), target = found();
    check(body, BATCH);
    if (!body.requests?.length) bad('Must specify at least one request.');
    if (body.writeControl?.requiredRevisionId && body.writeControl.requiredRevisionId !== revisionOf(target.deck)) bad('The required revision ID does not match the latest revision.');
    const next = structuredClone(target.deck), r = random(); // the original stays until every step has worked
    const replies = body.requests.map((step, i) => {
      const [kind, ...others] = Object.keys(step);
      if (!kind || others.length) bad(`Invalid value at 'requests[${i}]': exactly one kind of request must be set.`);
      return STEPS[kind](next, step[kind], r) ?? {};
    });
    next.revision++;
    target.deck = next;
    return reply(200, { presentationId: id, replies, writeControl: { requiredRevisionId: revisionOf(next) } });
  }

  function drive(request) {
    const { method, path, query } = request, id = path.split('/')[4];
    const show = f => ({ kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed, ownedByMe: f.ownedByMe, createdTime: new Date(f.createdTime).toISOString(), appProperties: f.appProperties });
    const USUAL = 'kind,id,name,mimeType', masked = (value, usual, known) => pick(value, query.get('fields') ?? usual, known, m => driveBad('invalidParameter', m));
    if (!id) {
      if (method !== 'GET') driveBad('badRequest', 'This simulator makes presentations through the Slides API only.');
      allow(query, 'q', 'fields', 'pageSize', 'pageToken', 'spaces');
      const size = Number(query.get('pageSize') ?? 100);
      if (!Number.isInteger(size) || size < 1) driveBad('invalidParameter', `Invalid value '${query.get('pageSize')}' for pageSize.`);
      const all = state.files.filter(f => f.byApp).filter(parseSearch(query.get('q')));
      const { items, nextPageToken } = page(all, query, Math.min(size, 1000));
      return reply(200, masked({ kind: 'drive#fileList', incompleteSearch: false, nextPageToken, files: items.map(show) }, `kind,incompleteSearch,nextPageToken,files(${USUAL})`, LIST_FIELDS));
    }
    allow(query, 'fields');
    const found = visible(id);
    if (!found) throw driveError(404, 'notFound', `File not found: ${id}.`);
    if (method === 'PATCH') {
      const body = bodyOf(request);
      check(body, { name: text, trashed: flag });
      Object.assign(found, body);
    } else if (method !== 'GET') throw refusal(404, 'Not found');
    return reply(200, masked(show(found), USUAL, FILE_FIELDS));
  }

  const sim = createSim({
    name: 'Google Slides', serves: ['https://slides.googleapis.com/v1/'], state, clock, onState: next => { state = next; },
    async route(request, sim) {
      const onDrive = request.url.hostname === 'www.googleapis.com';
      try {
        if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) throw onDrive ? driveError(401, 'authError', 'Invalid Credentials') : refusal(401, 'Request had invalid authentication credentials.');
        // ASSUMED to be Google's usual wording.
        if (!sim.scopes.includes('https://www.googleapis.com/auth/drive.file')) throw onDrive ? driveError(403, 'insufficientPermissions', 'Insufficient Permission') : refusal(403, 'Request had insufficient authentication scopes.', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
        if (!onDrive) return slides(request);
        if (/^\/drive\/v3\/files(\/[\w-]+)?$/.test(request.path)) return drive(request);
        throw refusal(404, 'Not found');
      } catch (e) { if (e instanceof Response) return e; throw e; }
    },
    refuse: status => status === 403 ? TOO_FAST[0]() : refusal(status, status === 429 ? 'Quota exceeded.' : 'Simulated trouble'),
    view: s => s.files.filter(f => f.deck && f.byApp && !f.trashed).map(f => ({ id: f.id, name: f.name, kind: 'presentation', items: shapesOf(f.deck).map(describe) })),
    tamper(s, kind, id) {
      const d = s.files.find(f => f.id === id && f.byApp && !f.trashed)?.deck, all = d ? shapesOf(d) : [];
      if (!all.length) return false;
      const at = all.length >> 1, mine = all[at].e, look = e => JSON.stringify([e.shape.shapeType, fillOf(e)]);
      if (kind === 'remove') { const on = d.slides[all[at].n]; on.pageElements = on.pageElements.filter(e => e !== mine); }
      else if (kind === 'move') { // swaps the places of two shapes that don't look the same
        const other = all.find(({ n, e }) => n === all[at].n && look(e) !== look(mine))?.e;
        if (!other) return false;
        [mine.transform, other.transform] = [other.transform, mine.transform];
      } else if (kind === 'edit') { // paints it in a colour that another shape has, or in the opposite one
        const other = all.find(({ e }) => JSON.stringify(fillOf(e)) !== JSON.stringify(fillOf(mine)))?.e, { red = 0, green = 0, blue = 0 } = fillOf(mine) ?? {};
        mine.shape.shapeProperties.shapeBackgroundFill = { solidFill: { color: { rgbColor: other ? { ...fillOf(other) } : { red: 1 - red, green: 1 - green, blue: 1 - blue } }, alpha: 1 } };
      } else return false;
      d.revision++;
      return true;
    },
  });
  sim.scopes = ['https://www.googleapis.com/auth/drive.file']; // what the user agreed to. Empty it to act out an unticked box
  // Sheets and Forms use Drive as well. So of Drive's addresses, this answers only searches for presentations and the ones it holds.
  const { matches } = sim;
  sim.matches = address => {
    if (matches(address)) return true;
    const url = new URL(address), [, id] = /^\/drive\/v3\/files(?:\/([\w-]+))?$/.exec(url.pathname) ?? [null, null];
    if (url.origin !== 'https://www.googleapis.com' || id === null) return false;
    return id === undefined ? (url.searchParams.get('q') ?? '').includes(`'${DECK}'`) : state.files.some(f => f.id === id && f.deck);
  };
  return sim;
}

// Everything a person would see: [{ n: slide number from 0, e: element }].
const shapesOf = d => d.slides.flatMap((s, n) => s.pageElements.filter(e => e.shape && !e.shape.placeholder).map(e => ({ n, e })));
const fillOf = e => e.shape.shapeProperties.shapeBackgroundFill?.solidFill?.color.rgbColor;
function describe({ n, e }) {
  const c = fillOf(e), hex = c ? '#' + [c.red, c.green, c.blue].map(x => Math.round((x ?? 0) * 255).toString(16).padStart(2, '0')).join('') : 'plain';
  const said = e.shape.text?.textElements.map(t => t.textRun?.content ?? '').join('').trim();
  return `Slide ${n + 1}: ${hex} ${e.shape.shapeType.toLowerCase().replaceAll('_', ' ')} at ${Math.round(e.transform.translateX / EMU.PT)}, ${Math.round(e.transform.translateY / EMU.PT)}${said ? ` saying "${said}"` : ''}`;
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
