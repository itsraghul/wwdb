// The rules the local servers give the browser. They must stop anything unexpected and still let every real connector work.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { PLATFORMS } from '../apps/wwdb/platforms.js';
import { LichessAuth } from '../apps/lichess/src/lichess-auth.js';
import { TrelloAuth } from '../apps/trello/src/trello-auth.js';
import { OgsAuth } from '../apps/ogs/src/ogs-auth.js';
import { createWorld } from '../sim/world.js';
import { virtualClock } from '../sim/kit.js';
import { pageRules } from '../scripts/page-rules.mjs';

process.env.PORT = '0'; // any free port
const servers = { wwdb: (await import('../apps/wwdb/server.mjs')).server, sheets: (await import('../apps/sheets/server.mjs')).server };
for (const s of Object.values(servers)) if (!s.listening) await once(s, 'listening');
after(() => Object.values(servers).forEach(s => { s.close(); s.closeAllConnections(); }));

const get = (name, path) => fetch(`http://localhost:${servers[name].address().port}${path}`);
const rulesOf = r => Object.fromEntries(r.headers.get('content-security-policy').split('; ').map(x => [x.split(' ')[0], x.split(' ').slice(1)]));
// How a browser matches an address: a path ending in / covers everything below it, any other path must be the same.
const allows = (list, address) => list.some(x => {
  if (!x.startsWith('https://')) return false;
  const rule = new URL(x), url = new URL(address);
  return rule.origin === url.origin && (rule.pathname.endsWith('/') ? url.pathname.startsWith(rule.pathname) : url.pathname === rule.pathname);
});

test('every page the local servers give out is locked down', async () => {
  for (const [name, path, signsIn] of [['wwdb', '/', false], ['wwdb', '/app.html', true], ['wwdb', '/callback.html', false], ['wwdb', '/privacy.html', false], ['sheets', '/', true]]) {
    const r = await get(name, path), rules = rulesOf(r), html = await r.text(), where = `${name}${path}`;
    assert.equal(r.status, 200);
    for (const [rule, value] of [['default-src', "'none'"], ['base-uri', "'none'"], ['form-action', "'none'"], ['frame-ancestors', "'none'"]]) assert.deepEqual(rules[rule], [value], `${where} ${rule}`);
    assert.ok(!/unsafe|\*| https?:( |;|$)/.test(r.headers.get('content-security-policy')), `${where} has no wide-open rule`);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cross-origin-opener-policy'), signsIn ? 'same-origin-allow-popups' : null, `${where} keeps its login popups`);
    if (!signsIn) for (const [rule, list] of Object.entries(rules)) assert.ok(!list.some(x => x.startsWith('https:')), `${where} contacts nobody (${rule})`);
    assert.doesNotMatch(html, /<[^>]+\s(style|on\w+)=/, `${where} has inline code that the rules would block`);
  }
  for (const path of ['/apps/wwdb/app.js', '/apps/wwdb/styles.css', '/nothing-here']) assert.equal((await get('wwdb', path)).headers.get('x-content-type-options'), 'nosniff');
});

test('inline code runs only if it is the page’s own', () => {
  const rules = html => pageRules(html), own = rules('<script>a()</script><style>p{}</style><script src="/x.js"></script>');
  assert.equal(own.match(/'sha256-/g).length, 2);
  assert.notEqual(own, rules('<script>b()</script><style>p{}</style><script src="/x.js"></script>'));
});

test('real connectors can reach what they need, and the paused ones nothing', async () => {
  const app = rulesOf(await get('wwdb', '/app.html'))['connect-src'], sheets = rulesOf(await get('sheets', '/'))['connect-src'];
  for (const p of PLATFORMS) {
    const clock = virtualClock(), world = createWorld({ clock }), sim = world.sims[p.id], asked = new Set(), { Backend } = await p.load();
    const db = new Backend({ getToken: () => p.practiceToken?.(sim.token) ?? sim.token, fetch: (url, o) => { asked.add(String(url)); return sim.fetch(url, o); }, wait: clock.sleep, now: clock.now, ...p.options });
    await db.connect('a practice phrase');
    await db.put('a', 'b'); await db.list(); await db.delete('a'); await db.erase();
    assert.ok(asked.size > 2);
    for (const url of asked) {
      assert.equal(allows(app, url), !p.unavailable, `${p.name}: ${url}`);
      if (p.id === 'sheets') assert.ok(allows(sheets, url), url);
    }
  }
});

test('signing in and out stays allowed', async () => {
  const app = rulesOf(await get('wwdb', '/app.html')), sheets = rulesOf(await get('sheets', '/')), asked = [], kept = new Map();
  const more = {
    redirect: 'http://localhost:5175/callback.html', storage: { setItem: (k, v) => kept.set(k, v), getItem: k => kept.get(k) ?? null, removeItem: k => kept.delete(k) },
    fetch: async url => { asked.push(String(url)); return Response.json({ access_token: 'sim', expires_in: 3600 }); },
  };
  for (const auth of [new LichessAuth(more), new OgsAuth({ clientId: 'app', ...more })]) {
    const state = new URL(await auth.begin()).searchParams.get('state');
    assert.ok(await auth.finish(`?code=x&state=${state}`)); await auth.signOut();
  }
  const trello = new TrelloAuth({ key: 'k', ...more }), back = new URL(new URL(trello.begin()).searchParams.get('return_url'));
  assert.ok(trello.finish(back.search, '#token=sim')); await trello.signOut();
  assert.equal(asked.length, 5);
  for (const url of asked) assert.ok(allows(app['connect-src'], url), url);
  const library = (await readFile(new URL('../src/google-auth.js', import.meta.url), 'utf8')).match(/s\.src = '([^']+)'/)[1];
  for (const page of [app, sheets]) {
    assert.ok(allows(page['script-src'], library));
    assert.ok(allows(page['connect-src'], 'https://oauth2.googleapis.com/revoke')); // where Google's library ends a login
    assert.ok(!allows(page['connect-src'], 'https://www.googleapis.com/upload/drive/v3/files') && !allows(page['connect-src'], 'https://example.com/'));
  }
});
