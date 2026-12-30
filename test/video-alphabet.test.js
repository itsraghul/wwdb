import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HANDLES, pick, seconds, source, usable } from '../scripts/make-video-alphabet.mjs';

const video = (id, views = 1000, change = () => {}) => {
  const v = {
    id, snippet: { title: `Film "${id}"`, publishedAt: '2012-05-01T00:00:00Z', liveBroadcastContent: 'none' }, contentDetails: { duration: 'PT4M3S', contentRating: {} },
    status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true, madeForKids: false }, statistics: { viewCount: String(views) },
  };
  change(v);
  return v;
};
const channels = (count, each) => Array.from({ length: count }, (_, c) => ({ id: `UC${String(c).padStart(3, '0')}`, videos: Array.from({ length: each }, (_, i) => video(`c${String(c).padStart(3, '0')}v${i}`, 1000 * (i + 1) + c)) }));

test('durations are read from YouTube’s format', () => {
  assert.deepEqual(['PT15M33S', 'PT1H', 'P1DT2S', 'PT59S', 'P0D', undefined, 'soon'].map(seconds), [933, 3600, 86402, 59, 0, 0, 0]);
});
test('live, private, hidden, restricted, new and very short videos are skipped', () => {
  assert.ok(usable(video('ok')));
  for (const change of [
    v => { v.snippet.liveBroadcastContent = 'live'; }, v => { v.liveStreamingDetails = {}; }, v => { v.status.privacyStatus = 'unlisted'; }, v => { v.status.privacyStatus = 'private'; },
    v => { v.status.embeddable = false; }, v => { v.status.madeForKids = true; }, v => { v.status.uploadStatus = 'rejected'; }, v => { v.contentDetails.duration = 'PT59S'; },
    v => { v.contentDetails.contentRating.ytRating = 'ytAgeRestricted'; }, v => { v.contentDetails.regionRestriction = { blocked: ['DE'] }; }, v => { v.snippet.publishedAt = '2024-01-01T00:00:00Z'; }, v => { delete v.status; },
  ]) assert.ok(!usable(video('bad', 1, change)), String(change));
});
test('rows hold 768 different videos, at most 12 a channel, from three channels each, the most watched first', () => {
  for (const [count, each] of [[64, 12], [70, 40], [97, 20], [256, 3], [300, 12]]) {
    const rows = pick(channels(count, each)), all = rows.flat(), per = {};
    assert.equal(rows.length, 256); assert.equal(new Set(all.map(v => v.id)).size, 768);
    for (const v of all) per[v.channel] = (per[v.channel] ?? 0) + 1;
    assert.ok(Math.max(...Object.values(per)) <= 12);
    for (const r of rows) {
      assert.equal(new Set(r.map(v => v.channel)).size, 3);
      assert.ok(Number(r[0].statistics.viewCount) >= Number(r[2].statistics.viewCount));
    }
  }
  assert.ok(pick(channels(70, 40)).flat().every(v => Number(v.statistics.viewCount) > 28_000), 'the most watched of each channel');
});
test('the order depends only on the videos, not on how they arrived', () => {
  const list = channels(80, 15), ids = c => pick(c).map(r => r.map(v => v.id));
  assert.deepEqual(ids(list.toReversed().map(c => ({ ...c, videos: c.videos.toReversed() }))), ids(list));
  assert.deepEqual(ids([...list, list[0]]), ids(list), 'a channel listed twice counts once');
});
test('too few videos is an error, and uneven channels still work', () => {
  assert.throws(() => pick(channels(63, 40)), /Only 756 usable videos/);
  const uneven = channels(120, 12).map((c, i) => ({ ...c, videos: c.videos.slice(0, i % 13) }));
  if (uneven.reduce((n, c) => n + c.videos.length, 0) >= 768) pick(uneven); else assert.throws(() => pick(uneven), /Only/);
});
test('the file it writes is a list the connector accepts', async () => {
  const rows = pick(channels(70, 12)), { ALPHABET } = await import('data:text/javascript,' + encodeURIComponent(source(rows)));
  assert.equal(ALPHABET.version, 1); assert.deepEqual(ALPHABET.rows, rows.map(r => r.map(v => v.id)));
  assert.equal(ALPHABET.title(rows[5][1].id), rows[5][1].snippet.title); assert.equal(ALPHABET.title('unknown'), '');
});
test('the script needs a key, and the channel list has enough different names', t => {
  assert.equal(new Set(HANDLES.map(h => h.toLowerCase())).size, HANDLES.length); assert.ok(HANDLES.length >= 64 * 1.3);
  if (existsSync(fileURLToPath(new URL('../src/video-alphabet.js', import.meta.url)))) return t.skip('the list exists');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/make-video-alphabet.mjs', import.meta.url))], { env: {}, encoding: 'utf8' });
  assert.equal(r.status, 1); assert.match(r.stderr, /YOUTUBE_API_KEY/);
});
