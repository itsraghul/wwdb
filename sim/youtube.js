// A stand-in for the YouTube Data API v3 calls WWDB makes, written from Google's documentation.
// It is not YouTube. docs/apis/youtube.md lists the facts and marks what the documentation leaves open.
import { createSim, realClock, reply } from './kit.js';

const COST = {
  'GET playlists': 1, 'POST playlists': 50, 'PUT playlists': 50, 'DELETE playlists': 50,
  'GET playlistItems': 1, 'POST playlistItems': 50,
};
const PARTS = {
  playlists: ['contentDetails', 'id', 'localizations', 'player', 'snippet', 'status'],
  playlistItems: ['contentDetails', 'id', 'snippet', 'status'],
};
const PARAMS = {
  'GET playlists': ['part', 'id', 'mine', 'maxResults', 'pageToken'],
  'GET playlistItems': ['part', 'id', 'playlistId', 'videoId', 'maxResults', 'pageToken'],
  'DELETE playlists': ['id'],
};
const CHANNEL = { channelId: 'UCsimulatedchannel000000', channelTitle: 'Sim Tester' };

// Read `reason`, not `domain`: Google documents the reasons and not the domains.
const error = (code, reason, message, domain = 'youtube') => reply(code, { error: { code, message, errors: [{ domain, reason, message }] } });
const bad = (reason, message) => error(400, reason, message);
const need = (ok, response) => { if (!ok) throw response; };

// Quotas start again at midnight Pacific Time, summer time included.
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

const item = (id, videoId, addedAt) => ({ id, videoId, addedAt });
const fresh = () => {
  const at = '2024-05-01T10:00:00.000Z';
  return {
    next: 1, gone: [], quota: { day: '', used: 0, limit: 10_000 },
    playlists: [{ // the user's own, which WWDB must never touch
      id: 'PLsimOwnPlaylist0000000000000000000', title: 'Songs for the road', description: 'Do not lose these', defaultLanguage: 'en', privacyStatus: 'unlisted', publishedAt: at,
      items: ['roadsong_01', 'roadsong_02', 'roadsong_01'].map((v, i) => item(`UEsimOwnItem${i}`, v, at)),
    }],
  };
};
const ours = state => state.playlists.filter(p => p.title.startsWith('WWDB'));

//   duplicates    false refuses a video that is already in the playlist
//   maxItems      200 is the only number on any Google page, and that page is out of date
//   maxPlaylists  Google documents the error but not the number
export function youtubeSim({ clock = realClock, state = {}, duplicates = true, maxItems = 200, maxPlaylists = Infinity } = {}) {
  Object.assign(state, { ...fresh(), ...state });
  const now = () => new Date(clock.now()).toISOString();
  const newId = (prefix, length) => prefix + (sim.state.next++).toString(36).padStart(length, '0');
  const find = id => sim.state.playlists.find(p => p.id === id);
  const today = () => {
    const q = sim.state.quota, day = pacific.format(clock.now());
    if (q.day !== day) Object.assign(q, { day, used: 0 });
    return q;
  };

  // ---------- replies ----------
  const only = (parts, resource) => Object.fromEntries(Object.entries(resource).filter(([k, v]) => v !== undefined && (['kind', 'etag', 'id'].includes(k) || parts.includes(k))));
  const showPlaylist = (p, parts) => only(parts, {
    kind: 'youtube#playlist', etag: `etag-${p.id}`, id: p.id,
    snippet: { publishedAt: p.publishedAt, ...CHANNEL, title: p.title, description: p.description, thumbnails: {}, localized: { title: p.title, description: p.description }, ...(p.defaultLanguage && { defaultLanguage: p.defaultLanguage }) },
    status: { privacyStatus: p.privacyStatus, podcastStatus: 'disabled' },
    contentDetails: { itemCount: p.items.length },
    player: { embedHtml: `<iframe src="https://www.youtube.com/embed/videoseries?list=${p.id}"></iframe>` },
  });
  // A deleted video stays in the playlist. The documentation names the fields that go missing, and the video id is not one of them.
  const showItem = (p, x, parts) => {
    const gone = sim.state.gone.includes(x.videoId);
    return only(parts, {
      kind: 'youtube#playlistItem', etag: `etag-${x.id}`, id: x.id,
      snippet: {
        publishedAt: x.addedAt, ...CHANNEL, playlistId: p.id, position: p.items.indexOf(x), resourceId: { kind: 'youtube#video', videoId: x.videoId }, thumbnails: {},
        ...(gone ? { title: 'Deleted video', description: 'This video is unavailable.' }
          : { title: `Video ${x.videoId}`, description: '', videoOwnerChannelTitle: 'Somebody', videoOwnerChannelId: 'UCsomebody00000000000000' }),
      },
      contentDetails: { videoId: x.videoId, ...(!gone && { videoPublishedAt: '2020-01-01T00:00:00Z' }) },
      status: gone ? {} : { privacyStatus: 'public' }, // what a deleted video shows here is not documented
    });
  };
  const listReply = (kind, items, total, extra = {}) => reply(200, { kind: `youtube#${kind}ListResponse`, etag: 'etag-list', ...extra, pageInfo: { totalResults: total, resultsPerPage: items.length }, items });

  // ---------- checking a request ----------
  const partsOf = (query, resource, writing) => {
    const parts = query.getAll('part').join(',').split(',').filter(Boolean);
    need(parts.length, bad('missingRequiredParameter', 'The part parameter is required.'));
    for (const p of parts) need(PARTS[resource].includes(p), bad('unknownPart', `Unknown part: ${p}`));
    need(!writing || parts.includes('snippet'), bad('unexpectedPart', 'The part parameter must include snippet.'));
    return parts;
  };
  const oneFilter = (query, names) => {
    const given = names.filter(n => query.get(n));
    need(given.length, bad('missingRequiredParameter', `Specify one of ${names.join(', ')}.`));
    need(given.length === 1, bad('incompatibleParameters', `Specify only one of ${given.join(', ')}.`));
    return given[0];
  };
  const idsOf = query => {
    const ids = query.getAll('id').join(',').split(',');
    need(ids.length <= 50, bad('invalid', 'At most 50 ids.'));
    return ids;
  };
  const pageOf = (query, all) => {
    const size = query.get('maxResults') ?? '5', token = query.get('pageToken');
    need(/^\d+$/.test(size) && Number(size) <= 50, bad('invalid', 'maxResults must be from 0 to 50.'));
    let start = 0;
    if (token !== null) {
      try { start = Number(/^page:(\d+)$/.exec(atob(token))[1]); } catch { throw bad('invalidPageToken', 'The page token is not valid.'); }
    }
    const end = start + Number(size), at = n => btoa(`page:${n}`);
    return { items: all.slice(start, end), extra: { ...(end > start && end < all.length && { nextPageToken: at(end) }), ...(start > 0 && { prevPageToken: at(Math.max(0, start - size)) }) } };
  };
  const bodyOf = (request, parts, resource) => {
    let body;
    need(/^application\/json\b/.test(request.headers.get('Content-Type') ?? ''), bad('badRequest', 'Send the body as application/json.'));
    try { body = JSON.parse(request.body); } catch { /* reported below */ }
    need(body && typeof body === 'object' && !Array.isArray(body), bad('badRequest', 'The body must be a JSON object.'));
    for (const key of Object.keys(body)) {
      need(['kind', 'etag', 'id', ...PARTS[resource]].includes(key), bad('badRequest', `Unknown field: ${key}`));
      need(!PARTS[resource].includes(key) || key === 'id' || parts.includes(key), bad('unexpectedPart', `${key} is in the body but not in part.`));
    }
    need(!body.localizations && !parts.includes('localizations'), bad('badRequest', 'The simulator does not support writing localizations.'));
    return body;
  };
  const playlistFields = body => {
    const { title, description = '', defaultLanguage = '' } = body.snippet ?? {}, privacy = body.status?.privacyStatus;
    const text = (s, max) => typeof s === 'string' && s.length <= max && !/[<>\u2028]/.test(s);
    need(title, bad('playlistTitleRequired', 'The request must specify a playlist title.'));
    need(text(title, 150) && text(description, 5000), bad('invalidPlaylistSnippet', 'The request provides an invalid playlist snippet.'));
    need(privacy === undefined || ['public', 'unlisted', 'private'].includes(privacy), bad('invalid', 'privacyStatus is not valid.'));
    return { title, description, defaultLanguage, ...(privacy && { privacyStatus: privacy }) };
  };

  // ---------- calls ----------
  const calls = {
    'GET playlists'({ query }) {
      const parts = partsOf(query, 'playlists'), all = sim.state.playlists;
      const { items, extra } = pageOf(query, [...all].reverse()); // the real order is not documented
      if (oneFilter(query, ['id', 'mine']) === 'id') {
        const found = idsOf(query).map(find).filter(Boolean);
        return listReply('playlist', found.map(p => showPlaylist(p, parts)), found.length);
      }
      need(query.get('mine') === 'true', bad('invalidMine', 'mine can only be true.'));
      return listReply('playlist', items.map(p => showPlaylist(p, parts)), all.length, extra);
    },
    'POST playlists'(request) {
      const parts = partsOf(request.query, 'playlists', true), body = bodyOf(request, parts, 'playlists'), fields = playlistFields(body);
      need(!body.status?.podcastStatus, bad('invalid', 'podcastStatus cannot be set when creating a playlist.'));
      need(sim.state.playlists.length < maxPlaylists, bad('maxPlaylistExceeded', 'The channel already has the maximum number of playlists allowed.'));
      const p = { id: newId('PL', 32), privacyStatus: 'private', ...fields, publishedAt: now(), items: [] };
      sim.state.playlists.push(p);
      return reply(200, showPlaylist(p, parts));
    },
    // Whatever the request leaves out of the snippet is cleared. The privacy status stays as it was.
    'PUT playlists'(request) {
      const parts = partsOf(request.query, 'playlists', true), body = bodyOf(request, parts, 'playlists');
      need(body.id, bad('required', 'The request must specify the playlist id.'));
      const fields = playlistFields(body), p = find(body.id);
      need(p, error(404, 'playlistNotFound', 'The playlist cannot be found.'));
      need(body.status?.podcastStatus !== 'enabled', bad('failedPrecondition', 'The playlist has no square image.'));
      return reply(200, showPlaylist(Object.assign(p, fields), parts));
    },
    'DELETE playlists'({ query }) {
      const id = query.get('id');
      need(id, bad('missingRequiredParameter', 'The id parameter is required.'));
      need(find(id), error(404, 'playlistNotFound', 'The playlist cannot be found.'));
      sim.state.playlists = sim.state.playlists.filter(p => p.id !== id);
      return reply(204);
    },
    'GET playlistItems'({ query }) {
      const parts = partsOf(query, 'playlistItems');
      if (oneFilter(query, ['id', 'playlistId']) === 'id') {
        const ids = idsOf(query), found = sim.state.playlists.flatMap(p => p.items.filter(x => ids.includes(x.id)).map(x => showItem(p, x, parts)));
        return listReply('playlistItem', found, found.length);
      }
      const p = find(query.get('playlistId')), video = query.get('videoId');
      need(p, error(404, 'playlistNotFound', 'The playlist cannot be found.'));
      const all = video ? p.items.filter(x => x.videoId === video) : p.items, { items, extra } = pageOf(query, all);
      return listReply('playlistItem', items.map(x => showItem(p, x, parts)), all.length, extra);
    },
    'POST playlistItems'(request) {
      const parts = partsOf(request.query, 'playlistItems', true), { snippet = {} } = bodyOf(request, parts, 'playlistItems');
      const { playlistId, resourceId, position } = snippet;
      need(playlistId, bad('playlistIdRequired', 'The request does not specify a playlist.'));
      need(resourceId, bad('resourceIdRequired', 'The request must specify a resourceId.'));
      need(resourceId.kind === 'youtube#video', bad('invalidResourceType', 'The kind must be youtube#video.'));
      const p = find(playlistId), videoId = resourceId.videoId;
      need(p, error(404, 'playlistNotFound', 'The playlist cannot be found.'));
      need(/^[\w-]{11}$/.test(videoId ?? '') && !sim.state.gone.includes(videoId), error(404, 'videoNotFound', 'The video cannot be found.'));
      need(position === undefined || (Number.isInteger(position) && position >= 0 && position <= p.items.length), bad('invalidPlaylistItemPosition', 'The position is not valid.'));
      need(duplicates || !p.items.some(x => x.videoId === videoId), error(409, 'videoAlreadyInPlaylist', 'The video is already in the playlist.'));
      need(p.items.length < maxItems, error(403, 'playlistContainsMaximumNumberOfVideos', 'The playlist already contains the maximum allowed number of items.'));
      const x = item(newId('UE', 40), videoId, now());
      p.items.splice(position ?? p.items.length, 0, x);
      return reply(200, showItem(p, x, parts));
    },
  };

  async function route(request) {
    if (sim.revoked || request.headers.get('Authorization') !== `Bearer ${sim.token}`) return error(401, 'authError', 'Invalid Credentials', 'global');
    // Every request with a login counts, even one that turns out to be wrong. The documentation says
    // at least 1 unit for those. This charges the full price, so that nobody relies on less.
    const name = `${request.method} ${request.path.replace('/youtube/v3/', '')}`, cost = COST[name] ?? 1, quota = today();
    if (quota.used + cost > quota.limit) return error(403, 'quotaExceeded', 'The request cannot be completed because you have exceeded your quota.', 'youtube.quota');
    quota.used += cost;
    if (!calls[name]) return error(404, 'notFound', `Not found, or not simulated: ${name}`, 'global');
    try {
      const allowed = PARAMS[name] ?? ['part'];
      for (const key of request.query.keys()) need(allowed.includes(key), bad('unexpectedParameter', `Unexpected parameter, or not simulated: ${key}`));
      need(!request.body || ['POST', 'PUT'].includes(request.method), bad('badRequest', 'The request body must be empty.'));
      return calls[name](request);
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }
  }

  // ---------- what a person could do ----------
  function tamper(state, kind, containerId) {
    const items = ours(state).find(p => !containerId || p.id === containerId)?.items;
    const other = items?.findIndex(x => x.videoId !== items[0].videoId) ?? -1; // the first video that differs from the opening one
    if (kind === 'remove' && items?.length) return !!items.splice(items.length >> 1, 1);
    if (other < 0) return false;
    if (kind === 'move') return !!items.splice(other, 0, ...items.splice(0, 1));
    if (kind === 'edit') return !!(items[0] = { ...items[0], id: newId('UE', 40), videoId: items[other].videoId });
    return false;
  }

  const TROUBLE = { 401: 'authError', 403: 'rateLimitExceeded', 404: 'notFound', 409: 'conflict', 429: 'RATE_LIMIT_EXCEEDED', 500: 'internalError', 503: 'backendError' };
  const sim = createSim({
    name: 'YouTube', clock, state, route, tamper,
    serves: ['https://www.googleapis.com/youtube/v3/', 'https://youtube.googleapis.com/youtube/v3/'],
    view: state => ours(state).map(p => ({ id: p.id, name: p.title, kind: 'playlist', items: p.items.map(x => x.videoId) })),
    refuse: status => error(status, TROUBLE[status] ?? 'badRequest', 'Simulated trouble', 'global'),
  });
  // Units used since midnight Pacific Time. Change sim.state.quota.limit to test running out.
  Object.defineProperty(sim, 'quota', { enumerable: true, get: () => { const { used, limit } = today(); return { used, limit }; } });
  return sim;
}
