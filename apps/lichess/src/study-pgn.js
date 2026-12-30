// Turns games into the text Lichess imports, and reads its study exports back.
export const toPgn = (name, moves) =>
  // Lichess takes the chapter name from the ChapterName tag when several games arrive together.
  `[Event "${name}"]\n[ChapterName "${name}"]\n[Result "*"]\n\n`
  + moves.map((m, i) => (i % 2 ? m : `${i / 2 + 1}. ${m}`)).join(' ') + ' *';

export const joinPgn = games => games.join('\n\n\n');

// Returns [{ id, name, moves }]. Moves are kept exactly as Lichess wrote them.
export function parseStudy(pgn) {
  const chapters = [];
  let chapter = null, inMoves = false, body = '';
  const finish = () => { if (chapter) chapters.push({ ...chapter, moves: movesOf(body) }); };
  for (const line of pgn.split(/\r?\n/)) {
    const tag = /^\[(\w+) "(.*)"\]\s*$/.exec(line);
    if (tag) {
      if (!chapter || inMoves) { finish(); chapter = { id: null, name: '' }; inMoves = false; body = ''; }
      if (tag[1] === 'ChapterName') chapter.name = tag[2];
      if (tag[1] === 'ChapterURL') chapter.id = tag[2].split('/').pop();
    } else if (line.trim()) { inMoves = true; body += line + '\n'; }
  }
  finish();
  return chapters;
}

const movesOf = body => body
  .replace(/\{[^}]*\}/g, ' ') // comments
  .split(/\s+/)
  .map(t => t.replace(/^\d+\.+/, '').replace(/[!?]+$/, '')) // move numbers and marks such as !?
  .filter(t => t && !/^(\*|1-0|0-1|1\/2-1\/2|\$\d+)$/.test(t));
