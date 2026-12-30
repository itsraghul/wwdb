// A tiny static server for local use. It answers only on this computer, and only for the listed folders.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const ROOT = new URL('../', import.meta.url);
const TYPES = { js: 'text/javascript', html: 'text/html; charset=utf-8', css: 'text/css', json: 'application/json', svg: 'image/svg+xml' };

export function serve({ port, page, folders, files = [], pages = {} }) {
  return createServer(async (req, res) => {
    if (!URL.canParse(req.url, 'http://x')) return res.writeHead(400).end('Bad request');
    const { pathname } = new URL(req.url, 'http://x'); // this also resolves any ".."
    const file = pathname === '/' ? page : pages[pathname] ?? pathname.slice(1), type = TYPES[file.split('.').pop()];
    const allowed = file === page || pages[pathname] || files.includes(file)
      || (/^[\w./-]+$/.test(file) && !file.includes('..') && !/(^|\/)(test|server\.mjs)/.test(file) && folders.some(f => file.startsWith(f + '/')));
    if (!allowed || !type) return res.writeHead(404).end('Not found');
    try {
      const body = await readFile(new URL(file, ROOT));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'origin' }).end(body);
    } catch { res.writeHead(404).end('Not found'); }
  }).listen(port, 'localhost', () => console.log(`Open http://localhost:${port}`));
}
