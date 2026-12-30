import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from '../scripts/build.mjs';

test('the public site has everything it loads, and no way to sign in', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'wwdb-build-')), out = pathToFileURL(folder + '/');
  t.after(() => rm(folder, { recursive: true, force: true }));
  await build(out);
  const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter(f => f.isFile()).map(f => join(f.parentPath, f.name));

  for (const file of files.filter(f => f.endsWith('.js') && !f.includes('vendor'))) {
    const code = await readFile(file, 'utf8');
    for (const [, name] of code.matchAll(/(?:from\s+|import\()'([^']+)'/g)) {
      if (name === 'chess.js') continue; // the import map below
      await assert.doesNotReject(access(new URL(name, pathToFileURL(file))), `${file} loads ${name}`);
    }
    assert.doesNotMatch(code, /accounts\.google\.com|lichess\.org\/oauth|requestAccessToken/, `${file} has login code`);
  }
  assert.ok(!files.some(f => /-auth\.js$/.test(f) && !f.endsWith('google-auth.js') || /callback|server\.mjs|\.test\.js$/.test(f)));

  for (const page of ['index.html', 'app.html', 'privacy.html']) {
    const html = await readFile(new URL(page, out), 'utf8');
    assert.match(html, /Content-Security-Policy.*default-src 'none'.*connect-src 'self'/, `${page} may only contact itself`);
    for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]+)"|"chess\.js":"/g)) if (path) await access(new URL('.' + path, out));
    if (page !== 'privacy.html') { assert.match(html, /"chess\.js":"\/vendor\/chess\.js"/); await access(new URL('vendor/chess.js', out)); await access(new URL('vendor/chess.js.LICENSE.txt', out)); }
  }
  assert.match(await readFile(new URL('app.html', out), 'utf8'), /<body data-mode="practice" data-practice-only>/);
  await assert.rejects(async () => (await import(new URL('apps/wwdb/login.js', out))).makeAuth(), /switched off/);
});
