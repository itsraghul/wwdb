// A simulated Lichess: its study API, from the official docs and Lichess's published source.
// Facts, sources and open questions are in docs/apis/lichess.md.
import { Chess } from 'chess.js';
import { createSim, realClock, reply, seeded } from './kit.js';

const SITE = 'https://lichess.org', OVERLAP = 'x-sim-overlap';
const DAY = 86_400_000, MAX_CHAPTERS = 64, MAX_PGN = 100_000;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const WHO = ['nobody', 'owner', 'contributor', 'member', 'everyone'];
const FORM = { name: null, visibility: ['private', 'unlisted', 'public'], computer: WHO, explorer: WHO, cloneable: WHO, shareable: WHO, chat: WHO };

const no = (status, error) => reply(status, { error });
const page = (status, text) => reply(status, text, { 'Content-Type': 'text/html; charset=utf-8' }); // what a study link answers without an Accept header
const tooMany = (text = 'Too many requests. Try again later.') => no(429, text);

// Lichess's own clean-up of chapter names: look-alike letters become plain ones, invisible ones go.
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u2000-\u200a\u200e\u200f\u2028-\u202f\u205f-\u2064\u2066-\u206f\u25a0\u2800\u3000\u3164\ufeff\uffa0\ufffc\u534d\u5350]/g;
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;
const clean = text => text.split(/([º°ª½])/).map((part, i) => (i % 2 ? part : part.normalize('NFKC'))).join('').replace(INVISIBLE, '').replace(CONTROL, '').trim();

// Plays moves from the start. Like Lichess, it silently stops at the first illegal one unless `strict`.
function play(moves, strict = false) {
  const g = new Chess();
  for (const move of moves) {
    try { g.move(move); } catch { if (strict) return null; break; }
  }
  // Lichess adds a comment to the last move of a finished game.
  const note = g.isCheckmate() ? (g.turn() === 'b' ? '1-0 White wins by checkmate.' : '0-1 Black wins by checkmate.')
    : g.isStalemate() ? '1/2-1/2 Draw by stalemate.' : g.isInsufficientMaterial() ? '1/2-1/2 The game is a draw.' : null;
  return { moves: g.history(), note };
}

function readPgn(pgn) {
  const tags = {}, TAG = /^\[(\w+) "((?:[^"\\]|\\.)*)"\]\s*$/gm;
  for (const [, name, value] of pgn.matchAll(TAG)) tags[name] = value.replace(/\\(.)/g, '$1').trim();
  const words = pgn.replace(TAG, '').replace(/\{[^}]*\}/g, ' ').split(/\s+/)
    .map(word => word.replace(/^\d+\.+/, '')).filter(word => word && !/^(\*|1-0|0-1|1\/2-1\/2|\$\d+)$/.test(word));
  return { tags, ...play(words) };
}

function writePgn(study, chapter, user, comments) {
  const when = new Date(chapter.createdAt).toISOString(), date = when.slice(0, 10).replaceAll('-', '.');
  const tags = {
    Event: chapter.event ?? `${study.name}: ${chapter.name}`, Date: date, Result: '*', Variant: 'Standard',
    ECO: '?', Opening: '?', // the real ones name the opening
    StudyName: study.name, ChapterName: chapter.name, ChapterURL: `${SITE}/study/${study.id}/${chapter.id}`,
    Annotator: `${SITE}/@/${user.username}`, UTCDate: date, UTCTime: when.slice(11, 19), Orientation: chapter.moves.length % 2 ? 'black' : 'white',
  };
  const moves = chapter.moves.map((m, i) => (i % 2 ? m : `${i / 2 + 1}. ${m}`)).join(' ');
  return Object.entries(tags).map(([k, v]) => `[${k} "${v.replace(/["\\]/g, '\\$&')}"]\n`).join('')
    + `\n${moves}${comments && chapter.note ? ` { ${chapter.note} }` : ''} *\n\n\n`;
}

const firstState = now => ({
  user: { id: 'practice', username: 'Practice' }, made: 0, used: {},
  studies: [{ // the user's own work, which WWDB must never touch
    id: 'myStudy1', name: 'Openings to learn', visibility: 'unlisted', shareable: 'everyone', createdAt: now - 90 * DAY, updatedAt: now - 30 * DAY,
    chapters: [
      { id: 'myChapt1', name: 'Italian Game', createdAt: now - 90 * DAY, moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'], note: 'Now castle.' },
      { id: 'myChapt2', name: 'London System', createdAt: now - 30 * DAY, moves: ['d4', 'd5', 'Bf4', 'Nf6', 'e3'], note: null },
    ],
  }],
});

const isOurs = (study, chapter) => /^WWDB \d+$/.test(study.name) && /^(WWDB cover |[0-9a-f]{24}-)/.test(chapter.name);

// Changes a game so that every move is still legal, which only WWDB's own checks can notice.
function altered(moves, kind) {
  if (kind === 'remove') return moves.slice(0, -1);
  if (kind === 'move') for (let i = moves.length - 3; i >= 0; i--) { // the same player makes two moves in the other order
    const swapped = [...moves];
    [swapped[i], swapped[i + 2]] = [swapped[i + 2], swapped[i]];
    if (moves[i] !== moves[i + 2] && play(swapped, true)) return swapped;
  }
  for (let i = moves.length - 1; i >= 0; i--) {
    const g = new Chess();
    moves.slice(0, i).forEach(m => g.move(m));
    for (const other of g.moves()) {
      const changed = moves.with(i, other);
      if (other !== moves[i] && play(changed, true)) return changed;
    }
  }
  return null;
}

export function lichessSim({ clock = realClock, state = firstState(clock.now()) } = {}) {
  const newId = () => { const random = seeded(++state.made); return Array.from({ length: 8 }, () => LETTERS[Math.floor(random() * LETTERS.length)]).join(''); };
  const blank = () => ({ id: newId(), name: 'Chapter 1', createdAt: clock.now(), moves: [], note: null });
  // Lichess's own limiter: the period starts at the first use, and one large request may overshoot the limit.
  const spend = (what, cost, limit, period) => {
    const now = clock.now(), used = state.used[what];
    if (!used || (used.cost >= limit && now > used.until)) state.used[what] = { cost, until: now + period };
    else if (used.cost >= limit) return false;
    else used.cost += cost;
    return true;
  };

  function importOne(study, pgn, name) {
    if (study.chapters.length >= MAX_CHAPTERS) return { error: 'Too many chapters' };
    if (pgn.length > MAX_PGN) return { error: 'PGN too large' };
    const { tags, moves, note } = readPgn(pgn);
    const title = name || tags.ChapterName || [tags.White, tags.Black].filter(Boolean).join(' - ') || tags.Event || '';
    const chapter = { ...blank(), name: clean(title).slice(0, 80) || `Chapter ${study.chapters.length + 1}`, moves, note };
    if (tags.Event && tags.Event !== '?') chapter.event = tags.Event;
    study.chapters.push(chapter);
    study.updatedAt = clock.now();
    return { chapter };
  }

  // Whether this caller may export a study; null means yes.
  function closed(study, me) {
    if (study.visibility === 'private' && !me) return 401;
    return study.shareable === 'everyone' || (me && study.shareable !== 'nobody') ? null : 403;
  }

  async function route({ method, path, query, headers, form }, sim) {
    if (headers.has(OVERLAP)) return tooMany();
    const auth = headers.get('Authorization'), me = auth === `Bearer ${sim.token}` && !sim.revoked, { studies, user } = state;
    if (auth && !me) return no(401, 'No such token');
    const comments = !query.has('comments') || ['true', '1', 'on', 'yes'].includes(query.get('comments'));
    const is = (verb, pattern) => method === verb && pattern.exec(path);
    const pgn = text => reply(200, text, { 'Content-Type': 'application/x-chess-pgn; charset=utf-8' });
    let m;

    // Open to strangers.
    if ((m = is('GET', /^\/api\/study\/(\w{8})(?:\/(\w{8}))?\.pgn$/))) {
      const study = studies.find(s => s.id === m[1]), chapters = study?.chapters.filter(c => !m[2] || c.id === m[2]);
      if (!chapters?.length) return page(404, m[2] ? 'Study or chapter not found' : 'Not found');
      const status = closed(study, me);
      return status ? page(status, 'This study is now private') : pgn(chapters.map(c => writePgn(study, c, user, comments)).join(''));
    }
    if ((m = is('GET', /^\/api\/study\/by\/([\w-]+)$/))) {
      const shown = studies.filter(s => m[1].toLowerCase() === user.id && (me || s.visibility === 'public')).sort((a, b) => b.updatedAt - a.updatedAt);
      return reply(200, shown.map(({ id, name, createdAt, updatedAt }) => JSON.stringify({ id, name, createdAt, updatedAt }) + '\n').join(''), { 'Content-Type': 'application/x-ndjson' });
    }

    if (!me) return no(401, 'Missing authorization header');
    if (is('DELETE', /^\/api\/token$/)) { sim.revoked = true; return reply(204); }
    if (is('GET', /^\/api\/account$/)) {
      if (!spend('account', 1, 30, 5 * 60_000)) return tooMany("Please don't poll this endpoint.");
      return reply(200, { ...user, url: `${SITE}/@/${user.username}` });
    }
    if (is('POST', /^\/api\/study$/)) {
      const data = form(), wrong = {};
      for (const [field, allowed] of Object.entries(FORM)) {
        if (!data[field]?.trim()) wrong[field] = ['This field is required'];
        else if (allowed ? !allowed.includes(data[field]) : data[field].length > 100) wrong[field] = ['Invalid value'];
      }
      if (Object.keys(wrong).length) return no(400, wrong);
      if (!spend('create', 1, 30, DAY)) return tooMany();
      const now = clock.now(), name = clean(data.name).replace(/\p{So}/gu, '').trim() || `${user.username}'s Study`;
      const study = { id: newId(), name, visibility: data.visibility, shareable: data.shareable, createdAt: now, updatedAt: now, chapters: [blank()] };
      studies.push(study);
      return reply(200, { id: study.id });
    }
    if ((m = is('POST', /^\/api\/study\/(\w{8})\/import-pgn$/))) {
      const data = form(), study = studies.find(s => s.id === m[1]), chapters = [];
      if (!data.pgn?.trim()) return no(400, { pgn: ['This field is required'] });
      const games = data.pgn.replaceAll('\r', '').trimStart().split(/\n\n(?=\[)/).filter(Boolean).slice(0, MAX_CHAPTERS); // more are dropped silently
      if (!spend('import', games.length, 1000, DAY)) return tooMany();
      let error = null;
      for (const [i, game] of study ? games.entries() : []) { // an unknown study answers 200 with no chapters
        const added = importOne(study, game, i ? '' : data.name);
        if (added.error) { error = added.error; break; } // the games before it stay
        chapters.push({ id: added.chapter.id, name: added.chapter.name });
      }
      return reply(200, { chapters, error });
    }
    if ((m = is('DELETE', /^\/api\/study\/(\w{8})\/(\w{8})$/))) {
      const study = studies.find(s => s.id === m[1]);
      if (!study) return page(404, 'Not found');
      const left = study.chapters.filter(c => c.id !== m[2]);
      if (left.length < study.chapters.length) { study.chapters = left.length ? left : [blank()]; study.updatedAt = clock.now(); }
      return reply(204); // also for a chapter that was already gone
    }
    return page(404, 'Not found');
  }

  const sim = createSim({
    name: 'Lichess', serves: [`${SITE}/`], route, state, clock, onState: next => { state = next; },
    refuse: status => status === 429 ? tooMany() : no(status, status === 401 ? 'No such token' : 'Simulated trouble'),
    view: s => s.studies.flatMap(study => study.chapters.filter(c => isOurs(study, c)).map(c => ({ id: c.id, name: c.name, kind: 'chapter', items: [...c.moves] }))),
    tamper(s, kind, id) {
      const study = s.studies.find(x => x.chapters.some(c => c.id === id && isOurs(x, c))), chapter = study?.chapters.find(c => c.id === id);
      const moves = chapter?.moves.length && ['move', 'remove', 'edit'].includes(kind) ? altered(chapter.moves, kind) : null;
      if (!moves) return false;
      Object.assign(chapter, play(moves));
      study.updatedAt = clock.now();
      return true;
    },
  });

  // Lichess asks for one request at a time, so a request that starts during another is refused.
  const answer = sim.fetch;
  let running = 0;
  sim.fetch = async (url, options = {}) => {
    const headers = new Headers(options.headers);
    if (running++) headers.set(OVERLAP, '1');
    try { return await answer(url, { ...options, headers }); } finally { running--; }
  };
  return sim;
}
