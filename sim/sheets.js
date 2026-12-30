// A simulated Google Sheets, with the part of Google Drive that finds, creates and bins files.
// Facts, sources and open questions are in docs/apis/sheets.md. It knows only the requests and
// fields listed below and refuses the rest with a 400, so a wrong call fails loudly here.
import { createSim, rateLimit, realClock, reply, seeded } from './kit.js';

const SHEET = 'application/vnd.google-apps.spreadsheet', MAX_CELLS = 20_000_000, MINUTE = 60_000;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const STATUS = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 503: 'UNAVAILABLE' };

// Refusals are thrown as ready-made responses.
const refusal = (code, message, more) => reply(code, { error: { code, message, status: STATUS[code] ?? 'UNKNOWN', ...more } });
const bad = message => { throw refusal(400, message); };
const driveError = (code, reason, message, location) => { throw reply(code, { error: { code, message, errors: [{ message, domain: 'global', reason, ...(location && { location, locationType: 'parameter' }) }] } }); };

// ---------- checking what was sent ----------
const int = v => Number.isInteger(v) && v >= 0 && v < 2 ** 31;
const text = v => typeof v === 'string';
const flag = v => typeof v === 'boolean';
const part = v => typeof v === 'number' && v >= 0 && v <= 1;
const pairs = v => v && typeof v === 'object' && Object.entries(v).every(([k, x]) => x === null || (text(x) && new TextEncoder().encode(k + x).length <= 124)) && Object.keys(v).length <= 30;

const STYLE = { rgbColor: { red: part, green: part, blue: part } };
const BATCH = {
  includeSpreadsheetInResponse: v => v === false,
  requests: [{
    addSheet: { properties: { sheetId: int, title: text, index: int, gridProperties: { rowCount: int, columnCount: int, hideGridlines: flag } } },
    deleteSheet: { sheetId: int },
    updateCells: { start: { sheetId: int, rowIndex: int, columnIndex: int }, rows: [{ values: [{ userEnteredFormat: { backgroundColorStyle: STYLE } }] }], fields: text },
    updateDimensionProperties: { range: { sheetId: int, dimension: v => v === 'ROWS' || v === 'COLUMNS', startIndex: int, endIndex: int }, properties: { pixelSize: int }, fields: text },
  }],
};
const FILE = { name: text, mimeType: text, appProperties: pairs, trashed: flag };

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
  for (const name of query.keys()) if (!names.includes(name)) bad(`Invalid JSON payload received. Unknown name "${name}": Cannot bind query parameter. Field '${name}' could not be found in request message.`);
}

// ---------- field masks, such as sheets.properties(sheetId,title) ----------
const COLOUR = { red: {}, green: {}, blue: {} };
const ANSWER = {
  spreadsheetId: {}, spreadsheetUrl: {}, properties: { title: {} },
  sheets: {
    properties: { sheetId: {}, title: {}, index: {}, sheetType: {}, gridProperties: { rowCount: {}, columnCount: {}, hideGridlines: {} } },
    data: { rowData: { values: { userEnteredFormat: { backgroundColor: COLOUR, backgroundColorStyle: { rgbColor: COLOUR } } } } },
  },
};
const FILE_ANSWER = { kind: {}, id: {}, name: {}, mimeType: {}, trashed: {}, createdTime: {}, modifiedTime: {}, appProperties: {} };
const LIST_ANSWER = { kind: {}, nextPageToken: {}, incompleteSearch: {}, files: FILE_ANSWER };

// { sheets: { properties: { title: {} } } }, where {} means everything below. Null if it makes no sense.
function parseMask(mask, known) {
  let at = 0;
  const list = (into, below) => {
    do {
      let node = into, shape = below;
      do {
        const name = /^(\*|\w+)/.exec(mask.slice(at))?.[0];
        if (!name) throw at;
        at += name.length;
        if (name === '*') break;
        const camel = name.replace(/_(\w)/g, (_, c) => c.toUpperCase());
        if (!Object.hasOwn(shape, camel)) throw at;
        node = node[camel] ??= {}; shape = shape[camel];
      } while ('./'.includes(mask[at] ?? ' ') && ++at);
      if (mask[at] === '(') { at++; list(node, shape); if (mask[at++] !== ')') throw at; }
    } while (mask[at] === ',' && ++at);
    return into;
  };
  try { const found = list({}, known); return at === mask.length ? found : null; } catch (e) { if (typeof e === 'number') return null; throw e; }
}
const pick = (value, mask) => Array.isArray(value) ? value.map(v => pick(v, mask))
  : !Object.keys(mask).length || typeof value !== 'object' ? value
    : Object.fromEntries(Object.keys(mask).filter(k => value[k] !== undefined).map(k => [k, pick(value[k], mask[k])]));

// ---------- colours ----------
// Google keeps each channel as a 32-bit float. A cell is stored as '#rrggbb' when that loses
// nothing, as three floats when it would, and as 0 when it has no colour.
const CHANNELS = ['red', 'green', 'blue'];
const short = v => { for (let digits = 1; ; digits++) { const s = Number(v.toPrecision(digits)); if (Math.fround(s) === v) return s; } };
const BYTES = Array.from({ length: 256 }, (_, b) => Math.fround(b / 255)), SHORT = BYTES.map(short);
const hex = bytes => '#' + bytes.map(b => b.toString(16).padStart(2, '0')).join('');
const bytesOf = cell => Array.isArray(cell) ? cell.map(v => Math.round(v * 255)) : [1, 3, 5].map(i => parseInt(cell.slice(i, i + 2), 16));
function toCell(rgb) {
  if (!rgb) return 0;
  const floats = CHANNELS.map(c => Math.fround(rgb[c] ?? 0)), bytes = floats.map(v => Math.round(v * 255));
  return bytes.every((b, i) => BYTES[b] === floats[i]) ? hex(bytes) : floats;
}
function toColour(cell) { // zeros are left out, so black is {}
  const values = Array.isArray(cell) ? cell.map(short) : bytesOf(cell).map(b => SHORT[b]);
  return Object.fromEntries(CHANNELS.map((c, i) => [c, values[i]]).filter(([, v]) => v));
}
const upToLast = (list, test) => list.slice(0, list.findLastIndex(test) + 1);

// ---------- the state ----------
const newTab = (sheetId, title, rowCount = 1000, columnCount = 26, more) => ({ sheetId, title, rowCount, columnCount, ...more, cells: [] });
const firstState = now => ({ made: 0, files: [{ // the user's own spreadsheet, which this app is not allowed to see
  id: 'myOwnBudgetSpreadsheet', name: 'Household budget', mimeType: SHEET, byApp: false, trashed: false, appProperties: {}, createdTime: now - 90 * 24 * 60 * MINUTE, modifiedTime: now,
  sheets: [{ ...newTab(0, 'December'), cells: [['#ffd966', '#ffd966'], [0, '#93c47d']] }],
}] });
const isOurs = tab => /^(art-[0-9a-f]{24}$|cover )/.test(tab.title);
const ourFiles = s => s.files.filter(f => f.byApp && !f.trashed && f.appProperties.wwdb);

// Each step changes a copy of the tabs. If one throws, the copy is thrown away.
const STEPS = {
  addSheet(tabs, { properties: p = {} }, fail, newId) {
    const title = p.title ?? `Sheet${tabs.length + 1}`, { rowCount, columnCount, ...more } = p.gridProperties ?? {};
    if (tabs.some(t => t.title === title)) fail(`A sheet with the name "${title}" already exists. Please enter another name.`);
    if (tabs.some(t => t.sheetId === p.sheetId)) fail(`A sheet with the ID ${p.sheetId} already exists.`);
    if (rowCount === 0 || columnCount === 0) fail('A grid needs at least one row and one column.');
    const tab = newTab(p.sheetId ?? newId(), title, rowCount, columnCount, more);
    if ([...tabs, tab].reduce((n, t) => n + t.rowCount * t.columnCount, 0) > MAX_CELLS) fail(`This would take the spreadsheet above the limit of ${MAX_CELLS} cells.`);
    tabs.splice(p.index ?? tabs.length, 0, tab);
    return { addSheet: { properties: propertiesOf(tab, tabs.indexOf(tab)) } };
  },
  deleteSheet(tabs, { sheetId = 0 }, fail) {
    tabOf(tabs, sheetId, fail);
    if (tabs.length === 1) fail("You can't remove all the sheets in a document.");
    tabs.splice(tabs.findIndex(t => t.sheetId === sheetId), 1);
  },
  updateCells(tabs, { start = {}, rows = [], fields = '' }, fail) {
    const tab = tabOf(tabs, start.sheetId ?? 0, fail), { rowIndex = 0, columnIndex = 0 } = start;
    maskOf(fields, { userEnteredFormat: { backgroundColorStyle: {} } }, fail);
    if (rowIndex + rows.length > tab.rowCount) fail(`Attempting to write row: ${tab.rowCount}, beyond the last requested row of: ${tab.rowCount - 1}`);
    const cells = tab.cells.map(row => [...row]);
    rows.forEach(({ values = [] }, r) => {
      if (columnIndex + values.length > tab.columnCount) fail(`Attempting to write column: ${tab.columnCount}, beyond the last requested column of: ${tab.columnCount - 1}`);
      while (cells.length <= rowIndex + r) cells.push([]);
      const row = cells[rowIndex + r];
      while (row.length < columnIndex + values.length) row.push(0);
      values.forEach((v, c) => { row[columnIndex + c] = toCell(v.userEnteredFormat?.backgroundColorStyle?.rgbColor); });
    });
    tab.cells = cells;
  },
  updateDimensionProperties(tabs, { range = {}, properties = {}, fields = '' }, fail) { // sizes are checked but not kept
    const tab = tabOf(tabs, range.sheetId ?? 0, fail), count = range.dimension === 'ROWS' ? tab.rowCount : tab.columnCount;
    maskOf(fields, { pixelSize: {} }, fail);
    if (!range.dimension || !('pixelSize' in properties)) fail('No dimension or size was given.');
    if ((range.startIndex ?? 0) >= (range.endIndex ?? count) || (range.endIndex ?? count) > count) fail(`The range does not fit in ${count} ${range.dimension}.`);
  },
};
const tabOf = (tabs, sheetId, fail) => tabs.find(t => t.sheetId === sheetId) ?? fail(`No sheet with id: ${sheetId}`);
const maskOf = (fields, known, fail) => fields ? parseMask(fields, known) ?? fail(`Invalid field: ${fields}`) : fail("At least one field must be listed in 'fields'. (Use '*' to indicate all fields.)");
const propertiesOf = (t, index) => ({
  ...(t.sheetId && { sheetId: t.sheetId }), title: t.title, index, sheetType: 'GRID', // a sheetId of 0 is left out, which is the stricter reading
  gridProperties: { rowCount: t.rowCount, columnCount: t.columnCount, ...(t.hideGridlines && { hideGridlines: true }) },
});
const dataOf = tab => [{ rowData: upToLast(tab.cells, row => row.some(Boolean)).map(row => {
  const values = upToLast(row, Boolean).map(cell => cell ? { userEnteredFormat: { backgroundColor: toColour(cell), backgroundColorStyle: { rgbColor: toColour(cell) } } } : {});
  return values.length ? { values } : {};
}) }];

// Drive's search language, for the terms this app could need, joined with "and".
function parseSearch(q) {
  const TERM = /\s*(?:(trashed)\s*(!?=)\s*(true|false)|(name|mimeType)\s*(!?=)\s*'((?:\\.|[^'\\])*)'|appProperties\s+has\s*\{\s*key\s*=\s*'((?:\\.|[^'\\])*)'\s+and\s+value\s*=\s*'((?:\\.|[^'\\])*)'\s*\})\s*(and\s+|$)/y;
  const plain = s => s.replace(/\\(.)/g, '$1'), tests = [];
  for (let more = q !== null; more;) {
    const m = TERM.exec(q);
    if (!m) driveError(400, 'invalid', 'Invalid Value', 'q');
    const [, trashed, sign, wanted, field, sign2, value, key, held, next] = m;
    if (trashed) tests.push(f => (f.trashed === (wanted === 'true')) === (sign === '='));
    else if (field) tests.push(f => (f[field] === plain(value)) === (sign2 === '='));
    else tests.push(f => f.appProperties[plain(key)] === plain(held));
    more = Boolean(next);
  }
  return f => tests.every(test => test(f));
}

export function sheetsSim({ clock = realClock, state = firstState(clock.now()) } = {}) {
  const random = () => seeded(++state.made);
  const newFileId = () => { const r = random(); return '1' + Array.from({ length: 43 }, () => LETTERS[Math.floor(r() * 64)]).join(''); };
  const reads = rateLimit(clock, 60, MINUTE), writes = rateLimit(clock, 60, MINUTE);
  const use = (limit, name) => {
    if (!limit.take()) throw refusal(429, `Quota exceeded for quota metric '${name} requests' and limit '${name} requests per minute per user' of service 'sheets.googleapis.com' for consumer 'project_number:0'.`, {
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'RATE_LIMIT_EXCEEDED', domain: 'googleapis.com', metadata: { service: 'sheets.googleapis.com', quota_limit_value: '60' } }],
    });
  };
  const parse = request => { try { return request.json(); } catch { return bad('Invalid JSON payload received.'); } };
  // With the drive.file permission, a file made by someone else might as well not exist.
  const visible = id => state.files.find(f => f.byApp && f.id === id);

  function drive(request) {
    const { method, path, query } = request, id = path.split('/')[4];
    const answer = (value, known, usual) => {
      const mask = parseMask(query.get('fields') ?? usual, known) ?? driveError(400, 'invalidParameter', `Invalid field selection ${query.get('fields')}`, 'fields');
      return reply(200, pick(value, mask));
    };
    const show = f => ({ kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mimeType, trashed: f.trashed, createdTime: new Date(f.createdTime).toISOString(), modifiedTime: new Date(f.modifiedTime).toISOString(), ...(Object.keys(f.appProperties).length && { appProperties: f.appProperties }) });
    const USUAL = 'kind,id,name,mimeType';

    if (!id && method === 'GET') {
      allow(query, 'q', 'fields', 'orderBy', 'pageSize', 'pageToken', 'spaces');
      const found = state.files.filter(f => f.byApp).filter(parseSearch(query.get('q'))), size = Number(query.get('pageSize') ?? 100), from = Number(query.get('pageToken') ?? 0);
      if (!Number.isInteger(size) || size < 1) driveError(400, 'invalidParameter', `Invalid value '${query.get('pageSize')}'. Values must be within the range: [1, 1000]`, 'pageSize');
      for (const key of (query.get('orderBy') ?? '').split(',').filter(Boolean).reverse()) {
        const [, field, down] = /^\s*(createdTime|modifiedTime|name)( desc)?\s*$/.exec(key) ?? driveError(400, 'invalid', 'Invalid Value', 'orderBy');
        found.sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0) * (down ? -1 : 1));
      }
      const end = from + Math.min(size, 1000);
      return answer({ kind: 'drive#fileList', incompleteSearch: false, ...(end < found.length && { nextPageToken: String(end) }), files: found.slice(from, end).map(show) }, LIST_ANSWER, `kind,incompleteSearch,nextPageToken,files(${USUAL})`);
    }
    allow(query, 'fields');
    if (!id && method === 'POST') {
      const body = parse(request);
      check(body, FILE);
      if (body.mimeType !== SHEET) bad('This simulator only makes spreadsheets.');
      const now = clock.now(), file = { id: newFileId(), name: body.name ?? 'Untitled', mimeType: SHEET, byApp: true, trashed: false, appProperties: { ...body.appProperties }, createdTime: now, modifiedTime: now, sheets: [newTab(0, 'Sheet1')] };
      state.files.push(file);
      return answer(show(file), FILE_ANSWER, USUAL);
    }
    const file = visible(id) ?? driveError(404, 'notFound', `File not found: ${id}.`, 'fileId');
    if (method === 'GET') return answer(show(file), FILE_ANSWER, USUAL);
    if (method === 'DELETE') { state.files.splice(state.files.indexOf(file), 1); return reply(204); }
    if (method !== 'PATCH') throw refusal(404, 'Not found');
    const { appProperties = {}, mimeType, ...body } = parse(request);
    check({ appProperties, ...body, ...(mimeType !== undefined && { mimeType }) }, FILE);
    if (mimeType !== undefined && mimeType !== SHEET) bad('The type of a file cannot be changed.');
    const merged = Object.fromEntries(Object.entries({ ...file.appProperties, ...appProperties }).filter(([, v]) => v !== null)); // null clears one
    Object.assign(file, body, { appProperties: merged, modifiedTime: clock.now() });
    return answer(show(file), FILE_ANSWER, USUAL);
  }

  function sheets(request) {
    const { method, path, query } = request, [, id, action] = /^\/v4\/spreadsheets\/([\w-]+)(?::(\w+))?$/.exec(path) ?? [];
    const file = () => visible(id) ?? (() => { throw refusal(404, 'Requested entity was not found.'); })();
    if (id && !action && method === 'GET') {
      use(reads, 'Read');
      allow(query, 'fields', 'ranges', 'includeGridData');
      const asked = query.get('fields'), mask = asked === null ? {} : parseMask(asked, ANSWER) ?? bad(`Request contains an invalid argument. Cannot find matching fields for path '${asked}'.`);
      const { sheets: tabs, name } = file(), all = !Object.keys(mask).length;
      const wanted = query.getAll('ranges').map(range => { // whole tabs only
        const title = /^'(.*)'$/.test(range) ? range.slice(1, -1).replaceAll("''", "'") : range;
        return tabs.find(t => t.title === title) ?? bad(`Unable to parse range: ${range}`);
      });
      // With a field mask, includeGridData is ignored.
      const withData = asked === null ? query.get('includeGridData') === 'true' : all || (mask.sheets && (!Object.keys(mask.sheets).length || mask.sheets.data));
      return reply(200, pick({
        spreadsheetId: id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}/edit`, properties: { title: name },
        sheets: tabs.flatMap((t, i) => wanted.length && !wanted.includes(t) ? [] : [{ properties: propertiesOf(t, i), ...(withData && { data: dataOf(t) }) }]),
      }, mask));
    }
    if (id && action === 'batchUpdate' && method === 'POST') {
      use(writes, 'Write');
      allow(query);
      const body = parse(request), target = file();
      check(body, BATCH);
      if (!body.requests?.length) bad('Must specify at least one request.');
      const tabs = target.sheets.map(t => ({ ...t })); // the original stays until every step has worked
      const replies = body.requests.map((step, i) => {
        const [kind, ...others] = Object.keys(step);
        if (!kind || others.length) bad(`Invalid value at 'requests[${i}]': exactly one kind of request must be set.`);
        return STEPS[kind](tabs, step[kind], message => bad(`Invalid requests[${i}].${kind}: ${message}`), () => Math.floor(random()() * 2 ** 31)) ?? {};
      });
      target.sheets = tabs;
      target.modifiedTime = clock.now();
      return reply(200, { spreadsheetId: id, replies });
    }
    throw refusal(404, 'Not found');
  }

  return createSim({
    name: 'Google Sheets', serves: ['https://www.googleapis.com/drive/v3/', 'https://sheets.googleapis.com/v4/'], state, clock, onState: next => { state = next; },
    async route(request, sim) {
      try {
        if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) throw refusal(401, 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.');
        if (/^\/drive\/v3\/files(\/[\w-]+)?$/.test(request.path)) return drive(request);
        return sheets(request);
      } catch (e) { if (e instanceof Response) return e; throw e; }
    },
    refuse: status => refusal(status, status === 429 ? 'Quota exceeded.' : 'Simulated trouble'),
    view: s => ourFiles(s).flatMap(f => f.sheets.filter(isOurs).map(t => ({
      id: `${f.id}/${t.sheetId}`, name: t.title, kind: 'tab', columns: t.columnCount, items: t.cells.flatMap(row => row.map(c => c ? hex(bytesOf(c)) : '')),
    }))),
    tamper(s, kind, id) {
      const [fileId, sheetId] = String(id).split('/'), file = ourFiles(s).find(f => f.id === fileId), tab = file?.sheets.find(t => isOurs(t) && String(t.sheetId) === sheetId);
      const spots = tab?.cells.flatMap((row, r) => row.map((cell, c) => ({ row, c, cell }))) ?? [];
      // Start in the middle. Skip black, because WWDB rightly reads a cell without a colour as black.
      const from = spots.slice(spots.length >> 1).concat(spots).find(x => x.cell && x.cell !== '#000000');
      if (!from) return false;
      if (kind === 'remove') from.row[from.c] = 0;
      else if (kind === 'edit') { const [r, g, b] = bytesOf(from.cell); from.row[from.c] = hex([(r + 128) % 256, g, b]); }
      else if (kind === 'move') {
        const to = spots.find(x => x.cell && String(x.cell) !== String(from.cell));
        if (!to) return false;
        [from.row[from.c], to.row[to.c]] = [to.cell, from.cell];
      } else return false;
      file.modifiedTime = clock.now();
      return true;
    },
  });
}
