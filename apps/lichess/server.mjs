// Serves the Lichess app at http://localhost:5174 and nothing else.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const ROOT = new URL('../../', import.meta.url);
const FILES = {
  '/': 'apps/lichess/index.html',
  ...Object.fromEntries([
    'apps/lichess/app.js', 'apps/lichess/src/lichess-auth.js', 'apps/lichess/src/lichess-backend.js', 'apps/lichess/src/study-pgn.js',
    'src/vault.js', 'src/errors.js', 'src/codecs/chess.js', 'src/codecs/bigint.js', 'node_modules/chess.js/dist/esm/chess.js',
  ].map(f => ['/' + f, f])),
};
createServer(async (req, res) => {
  const file = FILES[new URL(req.url, 'http://x').pathname];
  if (!file) return res.writeHead(404).end('Not found');
  try {
    const body = await readFile(new URL(file, ROOT));
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'origin' }).end(body);
  } catch { res.writeHead(500).end('Missing file. Run npm install first.'); }
}).listen(5174, 'localhost', () => console.log('Open http://localhost:5174'));
