import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtubeSim } from '../youtube.js';
import { virtualClock } from '../kit.js';

const API = 'https://www.googleapis.com/youtube/v3/';
const [A, B, C] = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'];

function setup(options = {}) {
  const clock = options.clock ?? virtualClock(), sim = youtubeSim({ clock, ...options });
  const call = async (method, path, body, headers = { Authorization: 'Bearer sim-token' }) => {
    const r = await sim.fetch(API + path, { method, headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
    const text = await r.text(), data = text ? JSON.parse(text) : undefined;
    return { status: r.status, data, reason: data?.error?.errors[0].reason };
  };
  const create = async (title, extra) => (await call('POST', 'playlists?part=snippet,status', { snippet: { title, ...extra }, status: { privacyStatus: 'private' } })).data.id;
  const add = (playlistId, videoId, more) => call('POST', 'playlistItems?part=snippet', { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId }, ...more } });
  const videos = async id => (await call('GET', `playlistItems?part=snippet&maxResults=50&playlistId=${id}`)).data.items.map(x => x.snippet.resourceId.videoId);
  return { sim, clock, call, create, add, videos };
}
const refused = (r, status, reason) => assert.deepEqual([r.status, r.reason], [status, reason]);

test('answers both addresses and needs a working login', async () => {
  const { sim, call } = setup();
  assert.ok(sim.matches(API + 'playlists') && sim.matches('https://youtube.googleapis.com/youtube/v3/playlists'));
  assert.equal((await sim.fetch('https://youtube.googleapis.com/youtube/v3/playlists?part=id&mine=true', { headers: { Authorization: 'Bearer sim-token' } })).status, 200);
  refused(await call('GET', 'playlists?part=id&mine=true', undefined, {}), 401, 'authError');
  refused(await call('GET', 'playlists?part=id&mine=true', undefined, { Authorization: 'Bearer other' }), 401, 'authError');
  sim.revoked = true;
  const r = await call('GET', 'playlists?part=id&mine=true');
  refused(r, 401, 'authError');
  assert.equal(r.data.error.code, 401);
  assert.deepEqual(Object.keys(r.data.error.errors[0]).sort(), ['domain', 'message', 'reason']);
});

test('keeps repeated videos in the order they were added', async () => {
  const { create, add, videos } = setup(), id = await create('WWDB x');
  for (const v of [A, B, A, A, C]) assert.equal((await add(id, v)).status, 200);
  assert.equal((await add(id, C, { position: 1 })).data.snippet.position, 1);
  assert.deepEqual(await videos(id), [A, C, B, A, A, C]);
});

test('can refuse repeated videos', async () => {
  const { create, add, videos } = setup({ duplicates: false }), id = await create('WWDB x');
  await add(id, A);
  refused(await add(id, A), 409, 'videoAlreadyInPlaylist');
  assert.deepEqual(await videos(id), [A]);
});

test('pages hold 5 items by default and 50 at most', async () => {
  const { sim, call, create, add } = setup(), id = await create('WWDB x');
  sim.state.quota.limit = 1e6;
  for (let i = 0; i < 101; i++) await add(id, i % 3 ? A : B);
  const list = q => call('GET', `playlistItems?part=snippet&playlistId=${id}${q}`);
  assert.equal((await list('')).data.items.length, 5);
  refused(await list('&maxResults=51'), 400, 'invalid');
  refused(await list('&pageToken=nonsense'), 400, 'invalidPageToken');
  const positions = [], sizes = [];
  let token = '';
  do {
    const { data } = await list(`&maxResults=50${token && `&pageToken=${encodeURIComponent(token)}`}`);
    positions.push(...data.items.map(x => x.snippet.position)); sizes.push(data.items.length);
    assert.equal(data.pageInfo.totalResults, 101);
    token = data.nextPageToken;
  } while (token);
  assert.deepEqual(sizes, [50, 50, 1]);
  assert.deepEqual(positions, positions.map((_, i) => i));
  assert.equal((await list(`&videoId=${B}&maxResults=50`)).data.items.length, 34);
});

test('lists playlists by login or by id, with only the parts asked for', async () => {
  const { call, create } = setup(), id = await create('WWDB x');
  const mine = (await call('GET', 'playlists?part=snippet,contentDetails&mine=true')).data.items;
  assert.deepEqual(mine.map(p => p.snippet.title).sort(), ['Songs for the road', 'WWDB x']);
  assert.equal(mine[0].status, undefined);
  assert.deepEqual((await call('GET', `playlists?part=status&id=PLnothing,${id}`)).data.items.map(p => [p.id, p.status.privacyStatus]), [[id, 'private']]);
  refused(await call('GET', 'playlists?part=id'), 400, 'missingRequiredParameter');
  refused(await call('GET', `playlists?part=id&mine=true&id=${id}`), 400, 'incompatibleParameters');
  refused(await call('GET', 'playlists?part=id&mine=false'), 400, 'invalidMine');
});

test('an update clears what it leaves out, but not the privacy status', async () => {
  const { sim, call, create } = setup(), id = await create('WWDB writing', { description: 'notes', defaultLanguage: 'en' });
  const { status, data } = await call('PUT', 'playlists?part=snippet,status', { id, snippet: { title: 'WWDB done' } });
  assert.deepEqual([status, data.snippet.title, data.snippet.description, data.snippet.defaultLanguage, data.status.privacyStatus], [200, 'WWDB done', '', undefined, 'private']);
  assert.equal(sim.view()[0].name, 'WWDB done');
  refused(await call('PUT', 'playlists?part=snippet', { id }), 400, 'playlistTitleRequired');
  refused(await call('PUT', 'playlists?part=snippet', { snippet: { title: 'x' } }), 400, 'required');
  refused(await call('PUT', 'playlists?part=snippet', { id: 'PLnothing', snippet: { title: 'x' } }), 404, 'playlistNotFound');
});

test('new playlists are private unless told otherwise', async () => {
  const { call } = setup();
  assert.equal((await call('POST', 'playlists?part=snippet,status', { snippet: { title: 'WWDB x' } })).data.status.privacyStatus, 'private');
});

test('wrong requests fail', async () => {
  const { sim, call, create, add } = setup(), id = await create('WWDB x'), body = { snippet: { title: 'WWDB y' } };
  refused(await call('GET', 'playlists?mine=true'), 400, 'missingRequiredParameter');
  refused(await call('GET', 'playlists?part=snippets&mine=true'), 400, 'unknownPart');
  refused(await call('GET', 'playlists?part=id&mine=true&order=date'), 400, 'unexpectedParameter');
  refused(await call('GET', 'videos?part=id'), 404, 'notFound');
  refused(await call('PATCH', 'playlists?part=id'), 404, 'notFound');
  refused(await call('POST', 'playlists', body), 400, 'missingRequiredParameter');
  refused(await call('POST', 'playlists?part=status', { status: { privacyStatus: 'private' } }), 400, 'unexpectedPart');
  refused(await call('POST', 'playlists?part=snippet', { ...body, status: { privacyStatus: 'private' } }), 400, 'unexpectedPart');
  refused(await call('POST', 'playlists?part=snippet', { ...body, name: 'x' }), 400, 'badRequest');
  refused(await call('POST', 'playlists?part=snippet', { snippet: {} }), 400, 'playlistTitleRequired');
  refused(await call('POST', 'playlists?part=snippet', { snippet: { title: 'x'.repeat(151) } }), 400, 'invalidPlaylistSnippet');
  refused(await call('POST', 'playlists?part=snippet', { snippet: { title: '<b>' } }), 400, 'invalidPlaylistSnippet');
  refused(await call('POST', 'playlistItems?part=snippet', { snippet: { resourceId: {} } }), 400, 'playlistIdRequired');
  refused(await call('POST', 'playlistItems?part=snippet', { snippet: { playlistId: id } }), 400, 'resourceIdRequired');
  refused(await call('POST', 'playlistItems?part=snippet', { snippet: { playlistId: id, resourceId: { videoId: A } } }), 400, 'invalidResourceType');
  refused(await add('PLnothing', A), 404, 'playlistNotFound');
  refused(await add(id, A, { position: 5 }), 400, 'invalidPlaylistItemPosition');
  refused(await call('GET', 'playlistItems?part=snippet&playlistId=PLnothing'), 404, 'playlistNotFound');
  refused(await call('DELETE', 'playlists'), 400, 'missingRequiredParameter');
  refused(await call('DELETE', 'playlists?id=PLnothing'), 404, 'playlistNotFound');
  const auth = { Authorization: 'Bearer sim-token' };
  assert.equal((await sim.fetch(API + 'playlists?part=snippet', { method: 'POST', headers: auth, body: JSON.stringify(body) })).status, 400);
  assert.equal((await sim.fetch(API + 'playlists?part=snippet', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal(sim.view().length, 1);
});

test('a deleted video cannot be added, and keeps its id where it already was', async () => {
  const { sim, call, create, add, videos } = setup(), id = await create('WWDB x');
  await add(id, A); await add(id, B);
  sim.state.gone.push(A);
  refused(await add(id, A), 404, 'videoNotFound');
  assert.deepEqual(await videos(id), [A, B]);
  const [gone, fine] = (await call('GET', `playlistItems?part=snippet,contentDetails&playlistId=${id}`)).data.items;
  assert.deepEqual([gone.snippet.title, gone.snippet.description, gone.snippet.videoOwnerChannelId, gone.contentDetails], ['Deleted video', 'This video is unavailable.', undefined, { videoId: A }]);
  assert.ok(fine.snippet.videoOwnerChannelId && fine.contentDetails.videoPublishedAt);
});

test('full playlists and full channels are refused', async () => {
  const { create, add, call } = setup({ maxItems: 2, maxPlaylists: 2 }), id = await create('WWDB x');
  await add(id, A); await add(id, B);
  refused(await add(id, C), 403, 'playlistContainsMaximumNumberOfVideos');
  refused(await call('POST', 'playlists?part=snippet', { snippet: { title: 'WWDB y' } }), 400, 'maxPlaylistExceeded');
});

test('counts quota, failed calls included, and stops at the limit', async () => {
  const { sim, call, create, add } = setup();
  assert.deepEqual(sim.quota, { used: 0, limit: 10_000 });
  const id = await create('WWDB x');
  await add(id, A);
  await call('GET', 'playlists?part=id&mine=true');
  assert.equal(sim.quota.used, 101);
  await add(id, 'missing');
  await call('GET', 'playlists?part=nothing&mine=true');
  assert.equal(sim.quota.used, 152);
  sim.state.quota.limit = 160;
  refused(await add(id, A), 403, 'quotaExceeded');
  assert.equal((await call('GET', 'playlists?part=id&mine=true')).status, 200); // a read still fits
  assert.deepEqual(sim.view()[0].items, [A]);
});

test('quota starts again at midnight Pacific Time, in winter and in summer', async () => {
  for (const before of [Date.UTC(2026, 11, 30, 7, 58), Date.UTC(2026, 6, 2, 6, 58)]) {
    const clock = virtualClock(before), { sim, create } = setup({ clock });
    await create('WWDB x');
    clock.advance(60_000);
    assert.equal(sim.quota.used, 50);
    clock.advance(120_000);
    assert.equal(sim.quota.used, 0);
  }
});

test('deleting removes one playlist and nothing else', async () => {
  const { sim, call, create, add } = setup(), own = JSON.stringify(sim.state.playlists[0]);
  const x = await create('WWDB x'), y = await create('WWDB y');
  await add(x, A); await add(y, B);
  assert.equal((await call('DELETE', `playlists?id=${x}`)).status, 204);
  assert.deepEqual(sim.view().map(c => [c.id, c.name, c.kind, c.items]), [[y, 'WWDB y', 'playlist', [B]]]);
  assert.equal(JSON.stringify(sim.state.playlists[0]), own);
});

test('tampering changes the sequence', async () => {
  const { sim, create, add } = setup(), id = await create('WWDB x'), own = JSON.stringify(sim.state.playlists[0]);
  const items = () => sim.view()[0].items;
  assert.equal(sim.tamper('remove', id), false);
  await add(id, A); await add(id, A);
  assert.equal(sim.tamper('move', id), false); // two equal videos: no move would show
  await add(id, B); await add(id, C);
  assert.equal(sim.tamper('move', id), true);
  assert.deepEqual(items(), [A, B, A, C]);
  assert.equal(sim.tamper('edit'), true);
  assert.deepEqual(items(), [B, B, A, C]);
  assert.equal(sim.tamper('remove', id), true);
  assert.deepEqual(items(), [B, B, C]);
  assert.equal(sim.tamper('move', sim.state.playlists[0].id), false);
  assert.equal(JSON.stringify(sim.state.playlists[0]), own);
});

test('the state survives being saved as JSON', async () => {
  const first = setup(), id = await first.create('WWDB x');
  await first.add(id, A);
  const second = setup({ clock: first.clock, state: JSON.parse(JSON.stringify(first.sim.state)) });
  assert.deepEqual(second.sim.state, first.sim.state);
  assert.deepEqual(second.sim.quota, first.sim.quota);
  assert.notEqual(await second.create('WWDB y'), id);
  assert.deepEqual(await second.videos(id), [A]);
});

test('injected trouble looks like Google', async () => {
  const { sim, call, create, videos, add } = setup(), id = await create('WWDB x');
  sim.fail(500, 403, 'drop after');
  refused(await call('GET', 'playlists?part=id&mine=true'), 500, 'internalError');
  refused(await call('GET', 'playlists?part=id&mine=true'), 403, 'rateLimitExceeded');
  await assert.rejects(add(id, A), TypeError);
  assert.deepEqual(await videos(id), [A]);
});
