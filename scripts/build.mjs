// Builds the public site into dist/: the product site, and the app with practice mode only.
// Any static host can serve that folder. Run `npm run build`.
//
// Real accounts are kept out three times over: the app is told to stay in practice mode, the login
// code and its callback page are left out, and each page's own rules let it contact no other address.
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url), CHESS = '/node_modules/chess.js/dist/esm/chess.js', VENDOR = '/vendor/chess.js';
const FOLDERS = ['apps/site', 'apps/wwdb', ...['sheets', 'forms', 'lichess', 'trello', 'calendar', 'youtube', 'ogs', 'visualizer'].map(a => `apps/${a}/src`), 'src', 'sim'];
const PAGES = { 'index.html': 'apps/site/index.html', 'app.html': 'apps/wwdb/index.html', 'privacy.html': 'apps/wwdb/privacy.html' };
const NO_LOGIN = `// The public site has practice mode only, so the login code is left out.
const off = () => { throw new Error('Real accounts are switched off here.'); };
export const loginSteps = off, makeAuth = off, signIn = off, warmGoogle = off;
`;

const swap = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error(`Expected this once in the page: ${from}`);
  return text.replace(from, () => to);
};
// Only what is on the page itself may load, and nothing may be sent anywhere else.
function lock(html) {
  const inline = [...html.matchAll(/<script type="importmap">([^]*?)<\/script>/g)].map(m => ` 'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join('');
  const rules = `default-src 'none'; script-src 'self'${inline}; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'`;
  return swap(html, '<meta charset="utf-8">', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${rules}">`);
}

export async function build(out = new URL('dist/', ROOT)) {
  await rm(out, { recursive: true, force: true });
  await mkdir(new URL('vendor/', out), { recursive: true });
  for (const folder of FOLDERS) await cp(new URL(folder, ROOT), new URL(folder, out), {
    recursive: true, filter: from => !/\/test$|\/server\.mjs$|\.html$|-auth\.js$|\.md$|\.DS_Store$|\/(src|sim)\/index\.js$|\/src\/(formats|local|checks)\.js$|\/src\/(stores|caches)$/.test(from), // the last few are for the SDK only
  });
  await cp(new URL('.' + CHESS, ROOT), new URL('.' + VENDOR, out));
  await cp(new URL('node_modules/chess.js/LICENSE', ROOT), new URL('vendor/chess.js.LICENSE.txt', out)); // its licence asks for this
  await writeFile(new URL('apps/wwdb/login.js', out), NO_LOGIN);
  await writeFile(new URL('src/google-auth.js', out), '// No permissions, because nobody can sign in here.\nexport const SCOPES = {};\n');
  for (const [name, from] of Object.entries(PAGES)) {
    let html = await readFile(new URL(from, ROOT), 'utf8');
    if (name !== 'privacy.html') html = swap(html, CHESS, VENDOR);
    if (name === 'app.html') html = swap(html, '<body data-mode="practice">', '<body data-mode="practice" data-practice-only>');
    if (name === 'privacy.html') html = swap(html, '<section aria-labelledby="where">', '<p>This public site only has practice mode, so nothing below about real accounts applies here. The company that hosts these pages can see which ones your browser asks for, and your IP address, as with any site.</p>\n\n<section aria-labelledby="where">');
    await writeFile(new URL(name, out), lock(html));
  }
  return (await readdir(out, { recursive: true, withFileTypes: true })).filter(f => f.isFile()).length;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Built ${await build()} files into dist/.`);
