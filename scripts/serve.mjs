// A tiny static server for local use. It answers only on this computer, and only for the listed folders.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { GOOGLE_LOGIN, pageRules } from './page-rules.mjs';
const ROOT = new URL('../', import.meta.url);
const TYPES = { js: 'text/javascript', html: 'text/html; charset=utf-8', css: 'text/css', json: 'application/json', svg: 'image/svg+xml' };

// `signsIn` lists the pages that log in to real accounts, each with the only addresses it may contact.
export function serve({ port, page, folders, files = [], pages = {}, signsIn = {} }) {
  const protect = (file, html) => ({
    // Other sites may not show these pages inside their own, where a click could be tricked out of someone.
    'Content-Security-Policy': `${pageRules(html, signsIn[file] && { ...GOOGLE_LOGIN, connect: [...GOOGLE_LOGIN.connect, ...signsIn[file]] })}; frame-ancestors 'none'`,
    // Cuts the link to whatever opened the page, but keeps the one to its login popups.
    ...(signsIn[file] && { 'Cross-Origin-Opener-Policy': 'same-origin-allow-popups' }),
  });
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!URL.canParse(req.url, 'http://x')) return res.writeHead(400).end('Bad request');
    const { pathname } = new URL(req.url, 'http://x'); // this also resolves any ".."
    const file = pathname === '/' ? page : pages[pathname] ?? pathname.slice(1), type = TYPES[file.split('.').pop()];
    const allowed = file === page || pages[pathname] || files.includes(file)
      || (/^[\w./-]+$/.test(file) && !file.includes('..') && !/(^|\/)(test|server\.mjs)/.test(file) && folders.some(f => file.startsWith(f + '/')));
    if (!allowed || !type) return res.writeHead(404).end('Not found');
    try {
      const body = await readFile(new URL(file, ROOT));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'origin', ...(file.endsWith('.html') && protect(file, body.toString())) }).end(body);
    } catch { res.writeHead(404).end('Not found'); }
  }).listen(port, 'localhost', () => console.log(`Open http://localhost:${port}`));
}
