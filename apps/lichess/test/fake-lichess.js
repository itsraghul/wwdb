// A stand-in for the Lichess calls WWDB makes, written from the official API docs and
// Lichess's published source. It is not Lichess.
import { Chess } from 'chess.js';

export function fakeLichess() {
  const studies = [], log = [];
  let n = 0, failures = [], active = 0;
  const f = { studies, log, busiest: 0, forcePublic: false, importLimit: Infinity, revoked: false, onImport: null };
  const id = () => (++n).toString(36).padStart(8, '0');
  const json = (status, data, headers) => new Response(JSON.stringify(data), { status, headers });
  const clean = s => s.replace(/\s+/g, ' ').trim().slice(0, 80);

  function importOne(study, pgn) {
    if (study.chapters.length >= 64) return { error: 'Too many chapters' };
    if (pgn.length > 100_000) return { error: 'PGN too large' };
    const tag = t => new RegExp(`\\[${t} "(.*)"\\]`).exec(pgn)?.[1];
    const g = new Chess();
    for (const t of pgn.replace(/^\[.*\]$/gm, '').split(/\s+/)) {
      if (!t || /^(\d+\.|\*|1-0|0-1|1\/2-1\/2)$/.test(t)) continue;
      try { g.move(t); } catch { break; } // Lichess silently stops at an illegal move
    }
    const chapter = { id: id(), name: clean(tag('ChapterName') ?? tag('Event') ?? `Chapter ${study.chapters.length + 1}`), moves: g.history(), mate: g.isCheckmate() };
    study.chapters.push(chapter);
    return { chapter };
  }
  const exportOne = (s, c, comments) => {
    const moves = c.moves.map((m, i) => (i % 2 ? m : `${i / 2 + 1}. ${m}`)).join(' ');
    return `[Event "${s.name}: ${c.name}"]\n[Result "*"]\n[Variant "Standard"]\n[ECO "?"]\n[Opening "?"]\n[StudyName "${s.name}"]\n[ChapterName "${c.name}"]\n`
      + `[ChapterURL "https://lichess.org/study/${s.id}/${c.id}"]\n[Annotator "https://lichess.org/@/Tester"]\n[UTCDate "2026.12.29"]\n[UTCTime "10:00:00"]\n\n`
      + `${moves}${comments && c.mate ? ' { White wins by checkmate. }' : ''} *\n\n\n`;
  };

  async function route(url, { method = 'GET', headers = {}, body }) {
    const u = new URL(url), p = u.pathname, me = !f.revoked && headers.Authorization === 'Bearer token';
    const form = body && Object.fromEntries(body);
    log.push(`${method} ${p}`);
    if (failures.length) {
      const x = failures.shift();
      if (x === 'drop') throw new TypeError('network');
      if (x === 'drop after') { await route(url, { method, headers, body }); throw new TypeError('network'); }
      if (x) return json(x, { error: 'busy' });
    }
    let m;
    if (method === 'GET' && (m = /^\/api\/study\/(\w{8})\.pgn$/.exec(p))) {
      const s = studies.find(s => s.id === m[1]);
      if (!s) return json(404, { error: 'Not found' });
      if (s.visibility === 'private' && (!me || s.shareable === 'nobody')) return json(403, { error: 'This study is now private' });
      return new Response(s.chapters.map(c => exportOne(s, c, u.searchParams.get('comments') !== 'false')).join(''));
    }
    if (!me) return json(401, { error: 'No such token' });
    if (p === '/api/account') return json(200, { id: 'tester', username: 'Tester' });
    if (p === '/api/study/by/tester') return new Response(studies.map(s => JSON.stringify({ id: s.id, name: s.name, createdAt: s.createdAt, updatedAt: 0 }) + '\n').reverse().join(''));
    if (method === 'POST' && p === '/api/study') {
      for (const k of ['name', 'visibility', 'computer', 'explorer', 'cloneable', 'shareable', 'chat']) if (!form[k]) return json(400, { error: { [k]: ['This field is required'] } });
      const s = { id: id(), name: form.name, visibility: f.forcePublic ? 'public' : form.visibility, shareable: form.shareable, createdAt: ++n, chapters: [{ id: id(), name: 'Chapter 1', moves: [] }] };
      studies.push(s);
      return json(200, { id: s.id });
    }
    if (method === 'POST' && (m = /^\/api\/study\/(\w{8})\/import-pgn$/.exec(p))) {
      const s = studies.find(s => s.id === m[1]), done = [];
      let error = null;
      for (const pgn of form.pgn.trim().split(/\n\n(?=\[)/)) {
        const r = done.length >= f.importLimit ? { error: 'Too many chapters' } : importOne(s, pgn);
        if (r.error) { error = r.error; break; }
        done.push(r.chapter);
      }
      if (f.onImport) { const go = f.onImport; f.onImport = null; go(s, done); }
      return json(200, { chapters: done.map(c => ({ id: c.id, name: c.name })), error });
    }
    if (method === 'DELETE' && (m = /^\/api\/study\/(\w{8})\/(\w{8})$/.exec(p))) {
      const s = studies.find(s => s.id === m[1]);
      if (!s) return json(404, { error: 'Not found' });
      s.chapters = s.chapters.filter(c => c.id !== m[2]);
      if (!s.chapters.length) s.chapters.push({ id: id(), name: 'Chapter 1', moves: [] });
      return new Response(null, { status: 204 });
    }
    return json(404, { error: 'Not found' });
  }
  f.fail = (...x) => { failures = x; };
  f.fetch = async (url, options = {}) => {
    f.busiest = Math.max(f.busiest, ++active);
    try { await null; return await route(url, options); } finally { active--; }
  };
  return f;
}
