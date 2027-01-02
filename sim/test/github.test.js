// Tests for the GitHub simulator itself, against the facts in docs/apis/github.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { githubSim, filesOf, pushTo } from '../github.js';
import { virtualClock } from '../kit.js';

const API = 'https://api.github.com', REPO = `${API}/repos/sim-user/wwdb-data`, GIT = `${REPO}/git`;
const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391', NOWHERE = '1'.repeat(40), HOUR = 3600_000;

function setup(options = {}) {
  const clock = virtualClock(), sim = githubSim({ clock, ...options });
  const call = async (method, url, body, headers = {}) => {
    const r = await sim.fetch(url, { method, headers: { Authorization: `Bearer ${sim.token}`, ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, data: text ? JSON.parse(text) : null, headers: r.headers };
  };
  const post = (what, body) => call('POST', `${GIT}/${what}`, body);
  const made = async (what, body) => { const r = await post(what, body); assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data; };
  const file = (path, mode = '100644', sha = EMPTY) => ({ path, mode, type: 'blob', sha });
  const commit = async (files = [file('a.sh'), file('b.sh', '100755')], more) => {
    await made('blobs', { content: '' });
    return (await made('commits', { message: 'x', tree: (await made('trees', { tree: files })).sha, ...more })).sha;
  };
  const refs = async prefix => (await call('GET', `${GIT}/matching-refs/${prefix}`)).data.map(r => r.ref);
  const refused = (r, status, pattern = /./) => { assert.equal(r.status, status, JSON.stringify(r.data)); assert.equal(r.data.status, String(status)); assert.match(JSON.stringify(r.data), pattern); };
  return { sim, clock, call, post, made, file, commit, refs, refused, repo: sim.state.repos[0] };
}

test('objects get the hashes that Git gives them', async () => {
  const { made, file, sim, clock } = setup();
  assert.equal((await made('blobs', { content: '' })).sha, EMPTY);
  // From `git hash-object`, `git mktree` and `git commit-tree`.
  const hello = (await made('blobs', { content: 'hello\n' })).sha;
  assert.equal(hello, 'ce013625030ba8dba906f756967f9e9ca394464a');
  assert.equal((await made('blobs', { content: btoa('hello\n'), encoding: 'base64' })).sha, hello);
  const tree = (await made('trees', { tree: [file('b.sh', '100755'), file('a.txt', '100644', hello)] })).sha;
  assert.equal(tree, '89ebd5e82b55ceafc9a77d9ba5e516ff26f7f389');
  const who = { name: 'A', email: 'a@example.com', date: '2026-12-29T12:00:00Z' };
  const first = (await made('commits', { message: 'one', tree, author: who })).sha;
  assert.equal(first, 'ece63ab68b8e2480149b8d668a1d1069317656b9');
  assert.equal((await made('commits', { message: 'two\n', tree, author: who, parents: [first] })).sha, '3d04a99c3dd67099693435044c462a4bc481d527');
  // Longer than one block of the hash, at every length around its edge.
  for (const n of [55, 56, 57, 63, 64, 65, 119, 120, 5000]) {
    const sha = (await made('blobs', { content: 'x'.repeat(n) })).sha, real = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`blob ${n}\0${'x'.repeat(n)}`));
    assert.equal(sha, Buffer.from(real).toString('hex'), String(n));
  }
  assert.ok(clock && sim);
});

test('files can be committed, put on a branch, listed, read and deleted', async () => {
  const { call, commit, made, refs, refused, sim } = setup(), sha = await commit();
  const { data } = await call('GET', `${GIT}/commits/${sha}`);
  assert.deepEqual([data.parents, data.message, data.author.date], [[], 'x', '2026-12-29T12:00:00Z']);
  const ref = await made('refs', { ref: 'refs/heads/new', sha });
  assert.deepEqual([ref.ref, ref.object.type, ref.object.sha], ['refs/heads/new', 'commit', sha]);
  assert.deepEqual((await call('GET', `${GIT}/ref/heads/new`)).data, ref);
  const tree = (await call('GET', `${GIT}/trees/${data.tree.sha}`)).data;
  assert.equal(tree.truncated, false);
  assert.deepEqual(tree.tree.map(({ path, mode, type, sha, size }) => [path, mode, type, sha, size]), [['b.sh', '100755', 'blob', EMPTY, 0], ['a.sh', '100644', 'blob', EMPTY, 0]], 'not in order');
  assert.deepEqual((await call('GET', `${GIT}/trees/new`)).data, tree, 'a branch name works too');
  refused(await call('GET', `${GIT}/trees/${sha}`), 404);
  assert.deepEqual(sim.view().find(b => b.name === 'new').items, ['-rw-r--r-- a.sh', '-rwxr-xr-x b.sh']);
  assert.equal((await call('DELETE', `${GIT}/refs/heads/new`)).status, 204);
  refused(await call('DELETE', `${GIT}/refs/heads/new`), 422, /does not exist/);
  refused(await call('GET', `${GIT}/ref/heads/new`), 404);
  assert.deepEqual(await refs('heads/new'), []);
});

test('what no branch leads to is gone after a while, and what is shared stays', async () => {
  const { call, clock, commit, made, repo } = setup(), sha = await commit();
  await made('refs', { ref: 'refs/heads/one', sha }); await made('refs', { ref: 'refs/heads/two', sha });
  clock.advance(5 * HOUR);
  await call('DELETE', `${GIT}/refs/heads/one`);
  clock.advance(5 * HOUR);
  await made('blobs', { content: 'x' });
  assert.equal((await call('GET', `${GIT}/commits/${sha}`)).status, 200, 'two still leads to it');
  await call('DELETE', `${GIT}/refs/heads/two`);
  assert.equal((await call('GET', `${GIT}/commits/${sha}`)).status, 200, 'not at once');
  clock.advance(5 * HOUR);
  await made('blobs', { content: 'x' });
  assert.equal((await call('GET', `${GIT}/commits/${sha}`)).status, 404);
  assert.equal(Object.keys(repo.commits).length, 1);
  assert.equal(filesOf(repo, 'refs/heads/main')[0].path, 'README.md');
});

test('refs are checked', async () => {
  const { post, commit, refused, call } = setup(), sha = await commit(), make = (ref, to = sha) => post('refs', { ref, sha: to });
  for (const ref of ['heads/x', 'refs/heads', 'refs/heads/', 'refs/heads/a b', 'refs/heads/a..b', 'refs/heads/a.lock', 'refs/heads/.a', 'refs/heads/a.', 'refs/heads/a~1', 'refs/heads/a:b', 'refs/heads/a//b', 'refs/heads/a@{b', `refs/heads/${'a'.repeat(40)}`, 'refs/heads/refs/x']) refused(await make(ref), 422);
  refused(await make('refs/heads/x', NOWHERE), 422, /Object does not exist/);
  refused(await make('refs/heads/x', 'abc'), 422);
  refused(await make('refs/heads/main'), 422, /already exists/);
  refused(await make('refs/heads/notes/today'), 422); // next to a branch called notes
  assert.equal((await make('refs/heads/a/b')).status, 201);
  refused(await make('refs/heads/a'), 422);
  refused(await call('DELETE', `${GIT}/refs/heads/main`), 422, /default branch/);
});

test('a list of refs comes in pages, by the start of the name', async () => {
  const { call, commit, made, refs, refused } = setup({ limits: { page: 3 } }), sha = await commit();
  assert.deepEqual(await refs('heads/wwdb'), ['refs/heads/wwdb', 'refs/heads/wwdb-ideas']);
  assert.deepEqual(await refs('tags/'), ['refs/tags/wwdb-v1']);
  for (let i = 0; i < 7; i++) await made('refs', { ref: `refs/heads/p${i}`, sha });
  const found = [];
  for (let url = `${GIT}/matching-refs/heads/p`, pages = 1; url; pages++) {
    const { data, headers } = await call('GET', url), link = headers.get('link') ?? '';
    found.push(data.length);
    url = /<([^>]+)>; rel="next"/.exec(link)?.[1];
    if (url) assert.match(url, /^https:\/\/api\.github\.com\/repositories\/101\//);
    assert.ok(pages < 5);
  }
  assert.deepEqual(found, [3, 3, 1]);
  refused(await call('GET', `${GIT}/matching-refs/heads/p?per_page=100`), 422);
  refused(await call('GET', `${GIT}/matching-refs/heads/p?page=0`), 422);
});

test('blobs, trees and commits are checked', async () => {
  const { post, made, file, refused, call } = setup();
  const tree = (...files) => post('trees', { tree: files });
  refused(await tree(file('a', '100644', NOWHERE)), 422, /not a valid blob/);
  await made('blobs', { content: '' });
  for (const bad of [file(''), file('a/b'), file('..'), file('.git'), file('a', '100600'), file('a', '040000'), { ...file('a'), type: 'tree' }, { ...file('a'), size: 0 }, null]) refused(await tree(bad), 422);
  refused(await tree(), 422); refused(await tree(file('a'), file('a', '100755')), 422, /duplicate/);
  refused(await post('trees', { tree: [file('a')], base_tree: NOWHERE }), 422, /base_tree/);
  refused(await post('blobs', {}), 422, /content/); refused(await post('blobs', { content: 1 }), 422); refused(await post('blobs', { content: '', encoding: 'hex' }), 422);
  const { sha } = await made('trees', { tree: [file('a')] });
  refused(await post('commits', { tree: sha }), 422, /message/); refused(await post('commits', { message: 'x', tree: NOWHERE }), 422);
  refused(await post('commits', { message: 'x', tree: sha, parents: [NOWHERE] }), 422); refused(await post('commits', { message: 'x', tree: sha, colour: 'red' }), 422, /colour/);
  refused(await call('POST', `${GIT}/blobs`, { content: '' }, { 'Content-Type': 'text/plain' }), 415);
  const short = setup({ limits: { treeEntries: 2 } });
  await short.made('blobs', { content: '' });
  const big = await short.made('trees', { tree: ['a', 'b', 'c'].map(p => short.file(p)) });
  assert.deepEqual([big.truncated, big.tree.length], [true, 2]);
});

test('the token reaches one repository, and nobody hears about the others', async () => {
  const { sim, call, refused, commit } = setup(), before = JSON.stringify(sim.state.repos);
  const { data } = await call('GET', `${API}/repos/Sim-User/WWDB-data`);
  assert.deepEqual([data.full_name, data.private, data.default_branch, data.fork], ['sim-user/wwdb-data', true, 'main', false]);
  refused(await call('GET', `${API}/repos/sim-user/my-app`), 404); refused(await call('GET', `${API}/repos/sim-user/my-app/git/ref/heads/main`), 404);
  refused(await call('POST', `${API}/repos/sim-user/my-app/git/blobs`, { content: '' }), 404);
  assert.equal((await call('GET', `${API}/repos/sim-user/public-page`)).status, 200);
  refused(await call('POST', `${API}/repos/sim-user/public-page/git/blobs`, { content: '' }), 403, /not accessible by personal access token/);
  refused(await call('GET', `${API}/user`), 404); refused(await call('PATCH', `${GIT}/refs/heads/notes`, { sha: NOWHERE }), 404); refused(await call('DELETE', REPO), 404);
  refused(await call('GET', `${REPO}/git/matching-refs/`), 404);
  refused(await call('GET', REPO, undefined, { Authorization: 'Bearer wrong' }), 401, /Bad credentials/);
  sim.revoked = true; refused(await call('GET', REPO), 401); sim.revoked = false;
  assert.equal(JSON.stringify(sim.state.repos), before);
  sim.readOnly = true; refused(await call('POST', `${GIT}/blobs`, { content: '' }), 403); sim.readOnly = false;
  sim.state.repos[0].archived = true; refused(await call('POST', `${GIT}/blobs`, { content: '' }), 403, /archived/); sim.state.repos[0].archived = false;
  sim.state.repos[0].refs = {};
  refused(await call('GET', `${GIT}/matching-refs/heads/x`), 409, /empty/);
  await assert.rejects(commit());
});

test('a header that GitHub does not list for web pages fails, as it would in a browser', async () => {
  const { call } = setup();
  await assert.rejects(call('GET', REPO, undefined, { 'X-GitHub-Api-Version': '2022-11-28' }), TypeError);
  assert.equal((await call('GET', REPO, undefined, { Accept: 'application/vnd.github+json' })).status, 200);
});

test('going too fast is a 403 or a 429, with the documented hints', async () => {
  const still = { ...virtualClock(), sleep: async () => {} };
  const fast = options => { const s = setup({ clock: still, ...options }); return { ...s, go: async (n, method = 'POST') => { let last; for (let i = 0; i < n; i++) last = await s.call(method, method === 'POST' ? `${GIT}/blobs` : REPO, method === 'POST' ? { content: '' } : undefined); return last; } }; };
  let s = fast();
  assert.equal((await s.go(80)).status, 201);
  const [a, b] = [await s.go(1), await s.go(1)];
  assert.deepEqual([a.status, b.status], [403, 429]);
  for (const r of [a, b]) { assert.match(r.data.message, /secondary rate limit/); assert.equal(r.headers.get('retry-after'), null, 'a web page would not see it'); }
  for (let i = 0; i < 6; i++) { still.advance(61_000); await s.go(70); }
  still.advance(61_000);
  assert.match((await s.go(1)).data.message, /secondary/, '500 an hour');
  s = fast({ retryAfter: true, limits: { contentPerMinute: 1 } });
  assert.equal((await s.go(2)).headers.get('retry-after'), '60');
  s = fast({ limits: { perHour: 5 } });
  const r = await s.go(6, 'GET');
  assert.equal(r.headers.get('x-ratelimit-remaining'), '0');
  assert.equal(Number(r.headers.get('x-ratelimit-reset')), Math.ceil((still.now() + HOUR) / 1000));
  still.advance(HOUR);
  assert.equal((await s.go(1, 'GET')).status, 200);
  s = fast();
  assert.equal((await s.go(900, 'GET')).status, 200); assert.match((await s.go(1, 'GET')).data.message, /secondary/);
});

test('files can be changed the way a person would, as a new commit', async () => {
  const { sim, commit, made, file, call, repo } = setup(), ref = 'refs/heads/x';
  const first = await commit([file('a', '100755'), file('b'), file('c'), file('d', '100755')]), modes = () => filesOf(repo, ref).map(f => f.path + (f.mode === '100755' ? '*' : '')).join(' ');
  await made('refs', { ref, sha: first });
  assert.equal(modes(), 'a* b c d*');
  assert.ok(sim.tamper('move', ref)); assert.equal(modes(), 'a* b c* d');
  assert.ok(sim.tamper('edit', ref)); assert.equal(modes(), 'a* b c d');
  assert.equal(sim.tamper('move', ref), false, 'two files alike');
  assert.ok(sim.tamper('remove', ref)); assert.equal(modes(), 'a* b d');
  assert.equal(sim.tamper('edit', 'refs/heads/none'), false);
  const { data } = await call('GET', `${GIT}/ref/heads/x`);
  assert.notEqual(data.object.sha, first);
  assert.equal((await call('GET', `${GIT}/commits/${data.object.sha}`)).data.parents.length, 1);
  pushTo(repo, ref, [...filesOf(repo, ref), { path: 'mine.txt', mode: '100644', content: 'hi' }], 0);
  assert.equal((await call('GET', `${GIT}/trees/x`)).data.tree[0].size, 2);
  const kept = JSON.stringify(sim.state);
  sim.state = JSON.parse(kept);
  assert.equal((await call('GET', `${GIT}/ref/heads/x`)).status, 200);
});
