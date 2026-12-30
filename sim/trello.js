// A simulated Trello, written from Trello's official documentation. Facts, sources and open
// questions are in docs/apis/trello.md. Where the documentation is silent this file is the
// stricter reading, and says so. Error texts are placeholders except where marked "documented".
import { createSim, rateLimit, realClock, reply } from './kit.js';

const KEY = 'sim-key', MAX_TEXT = 16384, PAGE = 1000, GAP = 16384;
// The disableAt numbers in Trello's examples. Real ones vary by board, so tests may change state.limits.
const LIMITS = { openBoards: 10, openCardsPerBoard: 5000, totalCardsPerBoard: 2000000, openCardsPerList: 5000, totalCardsPerList: 1000000, openListsPerBoard: 475, totalListsPerBoard: 2850 };

class Refused extends Error {
  constructor(status, body) { super(typeof body === 'string' ? body : body.message); this.status = status; this.body = body; }
}
const no = (status, body) => { throw new Refused(status, body); };
const bad = text => no(400, text);
const missing = () => no(404, 'The requested resource was not found.');

// Reading parameters. Each check takes (value, name) and returns the clean value or refuses.
const words = (...allowed) => (v, name) => allowed.includes(v) ? v : bad(`invalid value for ${name}`);
const text = min => (v, name) => typeof v === 'string' && v.length >= min && v.length <= MAX_TEXT ? v : bad(`invalid value for ${name}`);
const flag = (v, name) => [true, 'true'].includes(v) || ([false, 'false'].includes(v) ? false : bad(`invalid value for ${name}`));
const hex = (v, name) => /^[0-9a-f]{24}$/i.test(v) ? String(v).toLowerCase() : bad(`invalid value for ${name}`);
const place = (v, name) => v === 'top' || v === 'bottom' ? v
  : v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : bad(`invalid value for ${name}`);
const count = (v, name) => /^\d+$/.test(v) && +v >= 1 && +v <= PAGE ? +v : bad(`invalid value for ${name}`);
const moment = (v, name) => /^[0-9a-f]{24}$/i.test(v) ? v.toLowerCase()
  : v === 'null' ? null : Number.isNaN(Date.parse(v)) ? bad(`invalid value for ${name}`) : Date.parse(v);
const LIST_FILTER = words('all', 'closed', 'none', 'open'), CARD_FILTER = words('all', 'closed', 'none', 'open', 'visible');
const fieldsOf = names => (v, name) => v === 'all' || String(v).split(',').every(f => names.split(',').includes(f)) ? v : bad(`invalid or unsimulated ${name}`);
const ofBoard = fieldsOf('id,name,desc,descData,closed,idOrganization,idMemberCreator,pinned,starred,url,shortUrl,shortLink,prefs,limits');
const ofList = fieldsOf('id,name,closed,pos,idBoard,softLimit,subscribed,limits');
const ofCard = fieldsOf('id,name,desc,descData,closed,pos,idBoard,idList,idShort,idChecklists,idLabels,idMembers,labels,due,dueComplete,start,dateLastActivity,subscribed,shortLink,shortUrl,url');
const ofMember = fieldsOf('id,username,fullName,url'), ofToken = fieldsOf('id,identifier,idMember,dateCreated,dateExpires,permissions');

const PREFS = {
  permissionLevel: ['private', words('org', 'private', 'public')], voting: ['disabled', words('disabled', 'members', 'observers', 'org', 'public')],
  comments: ['members', words('disabled', 'members', 'observers', 'org', 'public')], invitations: ['members', words('members', 'admins')],
  selfJoin: [true, flag], cardCovers: [true, flag], cardAging: ['regular', words('pirate', 'regular')],
  background: ['blue', words('blue', 'orange', 'green', 'red', 'purple', 'pink', 'lime', 'sky', 'grey')],
};
const prefChecks = joiner => Object.fromEntries(Object.entries(PREFS).map(([name, [, check]]) => [`prefs${joiner}${name}`, check]));

const BOARD_FIELDS = 'name,desc,closed,idOrganization,pinned,url,shortUrl,prefs';
const LIST_FIELDS = 'name,closed,idBoard,pos';

export function trelloSim({ clock = realClock, state } = {}) {
  state ??= {
    next: 1, limits: { ...LIMITS }, boards: [], lists: [], cards: [],
    member: { id: '5f00000000a1b2c3d4000001', username: 'simplayer', fullName: 'Sim Player', url: 'https://trello.com/simplayer' },
    organization: { id: '5f00000000a1b2c3d4000002', name: 'simplayersworkspace' },
  };
  let { member, organization, limits } = state;

  // Requests in a window, plus how many are left for the documented headers.
  const meter = (max, ms) => {
    const gate = rateLimit(clock, max, ms);
    let times = [];
    return { max, ms, take: () => gate.take() && !!times.push(clock.now()), left: () => max - (times = times.filter(t => t > clock.now() - ms)).length };
  };
  const perToken = meter(100, 10000), perKey = meter(300, 10000), perMembers = meter(100, 900000), refusals = meter(200, 10000);
  let blockedUntil = 0;
  const tooMany = error => {
    if (clock.now() >= blockedUntil && !refusals.take()) blockedUntil = clock.now() + 10000;
    no(429, { error, message: 'Rate limit exceeded' });
  };
  const rateHeaders = () => Object.fromEntries([['token', perToken], ['key', perKey]].flatMap(([name, m]) => [
    [`x-rate-limit-api-${name}-interval-ms`, String(m.ms)], [`x-rate-limit-api-${name}-max`, String(m.max)], [`x-rate-limit-api-${name}-remaining`, String(m.left())]]));

  // Ids start with the creation time in seconds, as documented, and end with a counter.
  const newId = () => Math.floor(clock.now() / 1000).toString(16).padStart(8, '0') + 'a1b2c3d4e5' + (state.next++).toString(16).padStart(6, '0');
  const shortLink = id => 'Sm' + parseInt(id.slice(-6), 16).toString(36).padStart(6, '0');
  const byPos = (a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1);
  // The numbers behind 'top' and 'bottom' are not documented. Only the order is.
  const position = (pos, siblings) => {
    if (typeof pos === 'number') return pos;
    if (!siblings.length) return GAP;
    return pos === 'top' ? siblings.reduce((a, s) => Math.min(a, s.pos), Infinity) / 2 : siblings.reduce((a, s) => Math.max(a, s.pos), 0) + GAP;
  };

  const find = (kind, id) => state[kind].find(x => x.id === String(id).toLowerCase() || (kind !== 'lists' && shortLink(x.id) === id)) ?? missing();
  const listsOn = id => state.lists.filter(l => l.idBoard === id), cardsIn = id => state.cards.filter(c => c.idList === id);
  const room = (used, max, what) => used < max || no(403, `Too many ${what}`);   // 403 is documented, the text is not
  const gauge = (used, disableAt) => {
    const warnAt = Math.floor(disableAt * 0.9), status = used >= disableAt ? 'disabled' : used >= warnAt ? 'warn' : 'ok';
    return { status, disableAt, warnAt, ...(status !== 'ok' && { count: used }) };
  };

  const pick = (full, fields, always = {}) => {
    const names = fields === 'all' ? Object.keys(full) : fields.split(',');
    return Object.fromEntries([['id', full.id], ...names.map(n => [n, full[n]]), ...Object.entries(always)]);
  };
  const showBoard = (b, fields = BOARD_FIELDS, extra) => {
    const lists = listsOn(b.id), cards = state.cards.filter(c => c.idBoard === b.id), shortUrl = `https://trello.com/b/${shortLink(b.id)}`;
    return pick({ ...b, descData: null, idMemberCreator: b.idMemberCreator ?? member.id, pinned: false, starred: false, shortLink: shortLink(b.id), shortUrl,
      url: `${shortUrl}/${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
      limits: {
        cards: { openPerBoard: gauge(cards.filter(c => !c.closed).length, limits.openCardsPerBoard), totalPerBoard: gauge(cards.length, limits.totalCardsPerBoard) },
        lists: { openPerBoard: gauge(lists.filter(l => !l.closed).length, limits.openListsPerBoard), totalPerBoard: gauge(lists.length, limits.totalListsPerBoard) },
      } }, fields, extra);
  };
  const showList = (l, fields = 'all', extra) => {
    const cards = cardsIn(l.id);
    return pick({ ...l, softLimit: null, subscribed: false, limits: { cards: {
      openPerList: gauge(cards.filter(c => !c.closed).length, limits.openCardsPerList), totalPerList: gauge(cards.length, limits.totalCardsPerList) } } }, fields, extra);
  };
  const showCard = (c, fields = 'all') => {
    const shortUrl = `https://trello.com/c/${shortLink(c.id)}`;
    return pick({ ...c, descData: null, due: null, dueComplete: false, start: null, idChecklists: [], idLabels: [], idMembers: [], labels: [],
      subscribed: false, shortLink: shortLink(c.id), shortUrl, url: `${shortUrl}/${c.idShort}` }, fields);
  };

  const filterLists = (lists, filter) => filter === 'none' ? [] : lists.filter(l => filter === 'all' || l.closed === (filter === 'closed')).sort(byPos);
  // 'open' includes open cards in archived lists and 'visible' leaves them out, as documented.
  const filterCards = (cards, filter) => {
    const hidden = new Set(filter === 'visible' ? state.lists.filter(l => l.closed).map(l => l.id) : []);
    return filter === 'none' ? [] : cards.filter(c => filter === 'all' || (c.closed === (filter === 'closed') && !hidden.has(c.idList)));
  };
  // At most 1000 cards, documented. Which 1000 is not: this returns the newest, so paging with
  // `before` set to the smallest id reaches the rest. Nothing in the reply says it was cut.
  const pageOfCards = (cards, { filter = 'visible', limit = PAGE, before, since, sort, fields }) => {
    const older = (c, mark) => typeof mark === 'string' ? c.id < mark : parseInt(c.id.slice(0, 8), 16) * 1000 < mark;
    const newer = (c, mark) => typeof mark === 'string' ? c.id > mark : parseInt(c.id.slice(0, 8), 16) * 1000 > mark;
    const page = filterCards(cards, filter).filter(c => (before == null || older(c, before)) && (since == null || newer(c, since)))
      .sort((a, b) => a.id < b.id ? 1 : -1).slice(0, limit);
    return (sort === '-id' ? page : page.sort(byPos)).map(c => showCard(c, fields));
  };
  const PAGING = { filter: CARD_FILTER, limit: count, before: moment, since: moment, sort: words('-id'), fields: ofCard };

  const roomForList = (idBoard, open = true) => {
    const lists = listsOn(idBoard);
    if (open) room(lists.filter(l => !l.closed).length, limits.openListsPerBoard, 'open lists on this board');
    return lists;
  };
  const addList = (board, name, pos) => {
    room(roomForList(board.id).length, limits.totalListsPerBoard, 'lists on this board');
    const list = { id: newId(), name, closed: false, idBoard: board.id, pos: position(pos, listsOn(board.id)) };
    state.lists.push(list);
    return list;
  };
  // Cards in archived lists stay open, so they count towards the open limit. `not` is a card being moved or reopened.
  const roomForCard = (list, not) => {
    const others = state.cards.filter(c => c !== not && c.idBoard === list.idBoard), here = others.filter(c => c.idList === list.id), open = cs => cs.filter(c => !c.closed).length;
    room(open(others), limits.openCardsPerBoard, 'open cards on this board');
    room(others.length, limits.totalCardsPerBoard, 'cards on this board');
    room(open(here), limits.openCardsPerList, 'open cards in this list');
    room(here.length, limits.totalCardsPerList, 'cards in this list');
  };
  const roomForBoard = () => room(state.boards.filter(b => !b.closed).length, limits.openBoards, 'open boards in this free Workspace');

  const changeList = (list, { name, closed, idBoard, pos }) => {
    if (closed === false && list.closed) roomForList(list.idBoard);
    if (idBoard !== undefined && idBoard !== list.idBoard) {
      const board = find('boards', idBoard);
      room(roomForList(board.id, !list.closed).length, limits.totalListsPerBoard, 'lists on this board');
      list.idBoard = board.id;
      for (const card of cardsIn(list.id)) card.idBoard = board.id;
    }
    if (name !== undefined) list.name = name;
    if (closed !== undefined) list.closed = closed;
    if (pos !== undefined) list.pos = position(pos, listsOn(list.idBoard).filter(l => l !== list));
    return showList(list, LIST_FIELDS);
  };

  // Every simulated call: [method, path pattern, { required }, { optional }, handler(params, ...ids, sim)].
  const NAME = text(1);
  const me = id => ['me', member.id, member.username].includes(id) || missing();
  const ownToken = (token, sim) => token === sim.token || missing();
  const routes = [
    ['GET', '/members/:', {}, { fields: ofMember }, ({ fields = 'all' }, id) => (me(id), pick(member, fields))],
    ['GET', '/members/:/boards', {}, { filter: v => v, fields: ofBoard, lists: LIST_FILTER }, ({ filter = 'all', fields = 'all', lists }, id) => {
      me(id);
      const tests = { all: () => true, open: b => !b.closed, closed: b => b.closed, starred: () => false, members: b => b.prefs.permissionLevel === 'private',
        public: b => b.prefs.permissionLevel === 'public', organization: b => b.prefs.permissionLevel === 'org' };
      const wanted = filter.split(',').map(f => Object.hasOwn(tests, f) ? tests[f] : bad('invalid value for filter'));
      return state.boards.filter(b => wanted.some(test => test(b)))
        .map(b => showBoard(b, fields, lists && lists !== 'none' ? { lists: filterLists(listsOn(b.id), lists).map(l => showList(l)) } : {}));
    }],
    ['POST', '/boards', { name: NAME }, { desc: text(0), defaultLists: flag, defaultLabels: flag, idOrganization: v => v, ...prefChecks('_') }, p => {
      if (p.idOrganization !== undefined && ![organization.id, organization.name].includes(p.idOrganization)) bad('invalid value for idOrganization');
      roomForBoard();
      const prefs = Object.fromEntries(Object.entries(PREFS).map(([name, [usual]]) => [name, p[`prefs_${name}`] ?? usual]));
      const board = { id: newId(), name: p.name, desc: p.desc ?? '', closed: false, idOrganization: organization.id, prefs };
      state.boards.push(board);
      if (p.defaultLists ?? true) for (const name of ['To Do', 'Doing', 'Done']) addList(board, name, 'bottom');
      return showBoard(board);
    }],
    ['GET', '/boards/:', {}, { fields: ofBoard, lists: LIST_FILTER, list_fields: ofList }, ({ fields, lists = 'none', list_fields }, id) => {
      const board = find('boards', id);
      return showBoard(board, fields, lists === 'none' ? {} : { lists: filterLists(listsOn(board.id), lists).map(l => showList(l, list_fields)) });
    }],
    ['PUT', '/boards/:', {}, { name: NAME, desc: text(0), closed: flag, ...prefChecks('/') }, (p, id) => {
      const board = find('boards', id);
      if (p.closed === false && board.closed) roomForBoard();
      for (const name of ['name', 'desc', 'closed']) if (p[name] !== undefined) board[name] = p[name];
      for (const name of Object.keys(PREFS)) if (p[`prefs/${name}`] !== undefined) board.prefs[name] = p[`prefs/${name}`];
      return showBoard(board);
    }],
    // "Only closed boards can be deleted" is from the support site. The API reference does not mention it.
    ['DELETE', '/boards/:', {}, {}, (_, id) => {
      const board = find('boards', id);
      if (!board.closed) bad('Only closed boards can be deleted');
      for (const kind of ['cards', 'lists']) state[kind] = state[kind].filter(x => x.idBoard !== board.id);
      state.boards = state.boards.filter(b => b !== board);
      return { _value: null };
    }],
    ['GET', '/boards/:/lists', {}, { filter: LIST_FILTER, fields: ofList, cards: LIST_FILTER, card_fields: ofCard }, ({ filter = 'open', fields, cards = 'none', card_fields }, id) => {
      const lists = filterLists(listsOn(find('boards', id).id), filter), ids = new Set(lists.map(l => l.id));
      if (cards === 'none') return lists.map(l => showList(l, fields));
      // Whether the 1000 cap covers cards nested in lists is not documented. This assumes it does.
      const page = filterCards(state.cards.filter(c => ids.has(c.idList)), cards).sort((a, b) => a.id < b.id ? 1 : -1).slice(0, PAGE).sort(byPos);
      return lists.map(l => showList(l, fields, { cards: page.filter(c => c.idList === l.id).map(c => showCard(c, card_fields)) }));
    }],
    ['GET', '/boards/:/lists/:', {}, { fields: ofList }, ({ fields }, id, filter) => filterLists(listsOn(find('boards', id).id), LIST_FILTER(filter, 'filter')).map(l => showList(l, fields))],
    ['POST', '/boards/:/lists', { name: NAME }, { pos: place }, ({ name, pos = 'top' }, id) => showList(addList(find('boards', id), name, pos), LIST_FIELDS)],
    ['GET', '/boards/:/cards', {}, PAGING, (p, id) => { const board = find('boards', id); return pageOfCards(state.cards.filter(c => c.idBoard === board.id), p); }],
    ['GET', '/boards/:/cards/:', {}, { ...PAGING, filter: undefined }, (p, id, filter) => {
      const board = find('boards', id);
      return pageOfCards(state.cards.filter(c => c.idBoard === board.id), { ...p, filter: CARD_FILTER(filter, 'filter') });
    }],
    // The default position is documented as 'top' for POST /boards/{id}/lists and not at all here.
    ['POST', '/lists', { name: NAME, idBoard: hex }, { pos: place }, ({ name, idBoard, pos = 'top' }) => showList(addList(find('boards', idBoard), name, pos), LIST_FIELDS)],
    ['GET', '/lists/:', {}, { fields: ofList }, ({ fields = LIST_FIELDS }, id) => showList(find('lists', id), fields)],
    ['PUT', '/lists/:', {}, { name: NAME, closed: flag, idBoard: hex, pos: place }, (p, id) => changeList(find('lists', id), p)],
    ...Object.entries({ name: NAME, pos: place, closed: flag, idBoard: hex }).map(([field, check]) =>
      ['PUT', `/lists/:/${field}`, { value: check }, {}, ({ value }, id) => changeList(find('lists', id), { [field]: value })]),
    ['GET', '/lists/:/cards', {}, PAGING, (p, id) => pageOfCards(cardsIn(find('lists', id).id), p)],
    ['GET', '/lists/:/cards/:', {}, { ...PAGING, filter: undefined }, (p, id, filter) => pageOfCards(cardsIn(find('lists', id).id), { ...p, filter: CARD_FILTER(filter, 'filter') })],
    ['POST', '/lists/:/archiveAllCards', {}, {}, (_, id) => { for (const card of cardsIn(find('lists', id).id)) card.closed = true; return {}; }],
    // The name is optional in the documentation. So is pos, with no default given: this uses 'bottom'.
    ['POST', '/cards', { idList: hex }, { name: text(0), desc: text(0), pos: place }, ({ idList, name = '', desc = '', pos = 'bottom' }) => {
      const list = find('lists', idList);
      roomForCard(list);
      const idShort = state.cards.reduce((most, c) => c.idBoard === list.idBoard ? Math.max(most, c.idShort) : most, 0) + 1;
      const card = { id: newId(), name, desc, closed: false, idBoard: list.idBoard, idList: list.id, idShort, pos: position(pos, cardsIn(list.id)), dateLastActivity: new Date(clock.now()).toISOString() };
      state.cards.push(card);
      return showCard(card);
    }],
    ['GET', '/cards/:', {}, { fields: ofCard }, ({ fields }, id) => showCard(find('cards', id), fields)],
    ['PUT', '/cards/:', {}, { name: text(0), desc: text(0), closed: flag, idList: hex, pos: place }, (p, id) => {
      const card = find('cards', id), list = find('lists', p.idList ?? card.idList);
      if (list.id !== card.idList || (p.closed === false && card.closed)) roomForCard(list, card);
      Object.assign(card, { idList: list.id, idBoard: list.idBoard, dateLastActivity: new Date(clock.now()).toISOString() });
      for (const name of ['name', 'desc', 'closed']) if (p[name] !== undefined) card[name] = p[name];
      if (p.pos !== undefined) card.pos = position(p.pos, cardsIn(list.id).filter(c => c !== card));
      return showCard(card);
    }],
    ['DELETE', '/cards/:', {}, {}, (_, id) => { const card = find('cards', id); state.cards = state.cards.filter(c => c !== card); return { _value: null }; }],
    ['GET', '/tokens/:', {}, { fields: ofToken }, ({ fields = 'all' }, token, sim) => (ownToken(token, sim), pick({
      id: '5f00000000a1b2c3d4000003', identifier: "World's Worst Database", idMember: member.id, dateCreated: '2026-12-29T00:00:00.000Z', dateExpires: null,
      permissions: ['Member', 'Board', 'Organization'].map(modelType => ({ idModel: modelType === 'Member' ? member.id : '*', modelType, read: true, write: true })),
    }, fields))],
    ['DELETE', '/tokens/:', {}, {}, (_, token, sim) => { ownToken(token, sim); sim.revoked = true; return { _value: null }; }],
  ].map(([method, pattern, required, optional, run]) => ({ method, run, required, checks: { ...optional, ...required }, match: new RegExp(`^${pattern.replaceAll(':', '([^/]+)')}$`) }));

  // Parameters may come in the address or, for PUT and POST, in a JSON or form body.
  function params({ method, query, headers, body, json, form }) {
    const all = {};
    for (const [name, value] of query) name in all ? bad(`${name} was sent twice`) : all[name] = value;
    if (!body) return all;
    const type = headers.get('content-type') ?? '';
    if (!['PUT', 'POST'].includes(method)) bad('only PUT and POST take a body');
    let sent;
    if (type.startsWith('application/json')) { try { sent = json(); } catch { bad('invalid JSON'); } }
    else if (type.startsWith('application/x-www-form-urlencoded')) sent = form();
    else bad('the body needs a JSON or form Content-Type');
    if (!sent || typeof sent !== 'object' || Array.isArray(sent)) bad('invalid JSON');
    for (const [name, value] of Object.entries(sent)) name in all ? bad(`${name} was sent twice`) : all[name] = value;
    return all;
  }

  function answer(request, sim) {
    const all = params(request), header = request.headers.get('authorization');
    const signed = /^OAuth oauth_consumer_key="([^"]*)", ?oauth_token="([^"]*)"$/.exec(header ?? '');
    const [key, token] = header !== null ? signed?.slice(1) ?? [] : [all.key, all.token];
    delete all.key; delete all.token;
    if (key !== KEY) no(401, 'invalid key');
    if (token !== sim.token || sim.revoked) no(401, 'invalid token');      // documented text

    // Singular and plural names both work, as documented, and the documentation mixes trailing slashes.
    const path = request.path.replace(/^\/1/, '').replace(/\/$/, '').replace(/^\/(member|board|list|card|token)(?=\/|$)/, '/$1s');
    if (clock.now() < blockedUntil || !perKey.take()) tooMany('API_KEY_LIMIT_EXCEEDED');
    if (!perToken.take()) tooMany('API_TOKEN_LIMIT_EXCEEDED');
    // Documented limit, undocumented error name. Nested paths such as /members/me/boards are exempt.
    if (/^\/members(\/[^/]+)?$/.test(path) && !perMembers.take()) tooMany('API_MEMBERS_LIMIT_EXCEEDED');

    for (const { method, match, required, checks, run } of routes) {
      const found = method === request.method && match.exec(path);
      if (!found) continue;
      const clean = {};
      for (const [name, value] of Object.entries(all)) {
        if (!Object.hasOwn(checks, name) || !checks[name]) bad(`unknown or unsimulated parameter ${name}`);
        clean[name] = checks[name](value, name);
      }
      for (const name of Object.keys(required)) if (clean[name] === undefined) bad(`missing ${name}`);
      return run(clean, ...found.slice(1).map(decodeURIComponent), sim);
    }
    return missing();
  }

  return createSim({
    name: 'Trello', serves: ['https://api.trello.com/1/'], state, clock, onState: next => { state = next; ({ member, organization, limits } = state); },
    async route(request, sim) {
      // A real preflight on 2026-12-29 allowed only these request headers, so a browser blocks others.
      for (const name of request.headers.keys()) if (!['authorization', 'accept', 'content-type'].includes(name)) throw new TypeError('Failed to fetch');
      try {
        return reply(200, answer(request, sim), rateHeaders());
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return reply(error.status, error.body, rateHeaders());
      }
    },
    refuse: status => status === 429 ? reply(429, { error: 'API_TOKEN_LIMIT_EXCEEDED', message: 'Rate limit exceeded' }) : reply(status, status === 401 ? 'invalid token' : 'Simulated trouble'),
    view: s => s.lists.filter(l => !l.closed && !s.boards.find(b => b.id === l.idBoard)?.closed).sort(byPos)
      .map(l => ({ id: l.id, name: l.name, kind: 'list', items: s.cards.filter(c => c.idList === l.id && !c.closed).sort(byPos).map(c => c.name) })),
    tamper(s, kind, listId) {
      const cards = s.cards.filter(c => c.idList === listId && !c.closed).sort(byPos), [first] = cards;
      if (kind === 'move' && cards.length > 1) first.pos = cards.at(-1).pos + GAP;
      else if (kind === 'remove' && first) s.cards.splice(s.cards.indexOf(first), 1);
      else if (kind === 'edit' && cards.some(c => c.name !== first.name)) first.name = cards.find(c => c.name !== first.name).name;
      else return false;
      return true;
    },
  });
}
