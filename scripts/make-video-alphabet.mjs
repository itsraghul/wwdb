// Builds src/video-alphabet.js, the 256 videos and their spares that YouTube playlists are written with.
//   YOUTUBE_API_KEY=... node scripts/make-video-alphabet.mjs
// It runs once. Every saved playlist depends on the order, so an existing file is never replaced:
// a new list needs a new version number and must keep the old one readable.
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../src/video-alphabet.js', import.meta.url));
const API = 'https://youtube.googleapis.com/youtube/v3/';
const PER_CHANNEL = 12, ROWS = 256, SPARES = 2;
const BEFORE = '2021-01-01'; // a video that has lasted this long will probably stay
const SHORTEST = 60; // seconds
const PAGES = 40; // uploads come newest first, so very busy channels may have nothing old enough in reach
const BUDGET = 9000; // units, out of 10,000 a day

// Long-standing public institutions. The handles are from memory and were never checked against
// YouTube, so the script prints the name behind each one and skips any that is missing or too new.
export const HANDLES = `NASA NASAJPL NASAGoddard EuropeanSpaceAgency canadianspaceagency CERN fermilab BrookhavenLab argonne LLNL
  USGS NOAA WHOI MBARIvideo MontereyBayAquarium airandspace Smithsonian AMNHorg fieldmuseum calacademy naturalhistorymuseum
  sciencemuseum britishmuseum vamuseum Tate nationalgallery rijksmuseum museodelprado MuseeLouvre metmuseum MoMA gettymuseum guggenheim
  sfmoma whitneymuseum artinstitutechicago ComputerHistory LibraryOfCongress USNationalArchives britishlibrary britishpathe BFI
  mitocw MIT stanford Harvard YaleCourses Princeton caltech UCBerkeley cornell oxforduniversity CambridgeUniversity imperialcollege
  ETHZurich GreshamCollege PerimeterInstitute TheRoyalInstitution royalsociety naturevideo ScienceMagazine NOVAPBS pbsspacetime KQEDDeepLook
  besmart scifri TED TEDEd khanacademy crashcourse scishow numberphile Computerphile periodicvideos sixtysymbols DeepSkyVideos
  minutephysics MinuteEarth veritasium smartereveryday Vsauce kurzgesagt 3blue1brown standupmaths TheBrainScoop AmoebaSisters
  NatGeo BBCEarth CornellLab BlenderOfficial BlenderStudio internetarchive wikimediafoundation`.split(/\s+/);

export const seconds = iso => {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? '');
  return m ? [86400, 3600, 60, 1].reduce((n, unit, i) => n + unit * Number(m[i + 1] ?? 0), 0) : 0;
};
// `v` is a video resource with snippet, contentDetails, status, statistics and liveStreamingDetails.
export const usable = v => v.status?.privacyStatus === 'public' && v.status.uploadStatus === 'processed' && v.status.embeddable === true
  && v.status.madeForKids !== true // some actions aren't available for these
  && v.snippet?.liveBroadcastContent === 'none' && !v.liveStreamingDetails // past streams too
  && v.snippet.publishedAt < BEFORE && seconds(v.contentDetails?.duration) >= SHORTEST
  && v.contentDetails.contentRating?.ytRating !== 'ytAgeRestricted' && !v.contentDetails.regionRestriction;

const byViews = (a, b) => Number(b.statistics?.viewCount ?? 0) - Number(a.statistics?.viewCount ?? 0) || (a.id < b.id ? -1 : 1);

// channels: [{ id, videos }]. Returns 256 rows of [main, spare, spare], each from a different channel.
export function pick(channels) {
  const wanted = ROWS * (1 + SPARES), seen = new Set();
  const best = [...channels].sort((a, b) => (a.id < b.id ? -1 : 1)).filter(c => !seen.has(c.id) && seen.add(c.id))
    .map(c => [...new Map(c.videos.filter(usable).map(v => [v.id, v])).values()].sort(byViews).slice(0, PER_CHANNEL).map(v => ({ ...v, channel: c.id })));
  // Everyone's best video first, then everyone's second, so no channel dominates.
  const chosen = Array.from({ length: PER_CHANNEL }, (_, i) => best.flatMap(videos => videos[i] ?? [])).flat().slice(0, wanted);
  if (chosen.length < wanted) throw new Error(`Only ${chosen.length} usable videos, and ${wanted} are needed. Add more channels.`);
  // Side by side, one channel's videos fill at most 12 neighbouring places, so dealing them out
  // over 256 rows can never put two in the same row.
  const grouped = best.flatMap(videos => videos.filter(v => chosen.includes(v)));
  return Array.from({ length: ROWS }, (_, r) => [r, r + ROWS, r + 2 * ROWS].map(i => grouped[i]).sort(byViews));
}

export const source = rows => `// Made by scripts/make-video-alphabet.mjs. Never change the order: saved playlists depend on it.
const VIDEOS = [
${rows.map(r => `  ${JSON.stringify(r.map(v => [v.id, v.snippet.title]))},`).join('\n')}
];
const titles = new Map(VIDEOS.flat());
export const ALPHABET = { version: 1, rows: VIDEOS.map(r => r.map(([id]) => id)), title: id => titles.get(id) ?? '' };
`;

async function main() {
  const key = process.env.YOUTUBE_API_KEY;
  if (existsSync(OUT)) throw new Error('src/video-alphabet.js already exists, and its order must never change.');
  if (!key) throw new Error('Set YOUTUBE_API_KEY to a free YouTube Data API key.');
  let units = 0;
  // One request at a time. The key goes in a header, so it can't end up in an address or an error.
  const list = async (what, query) => {
    if (units >= BUDGET) throw new Error(`Stopped at ${units} units, to leave some of today's quota.`);
    units++;
    const r = await fetch(`${API}${what}?${new URLSearchParams({ maxResults: 50, ...query })}`, { headers: { 'X-Goog-Api-Key': key } });
    const body = await r.json().catch(() => ({}));
    if (r.status === 404) return { items: [] };
    if (!r.ok) throw new Error(`YouTube refused ${what} (${r.status} ${body.error?.errors?.[0]?.reason ?? ''}).`);
    return body;
  };
  try {
    const channels = [];
    for (const handle of HANDLES) {
      const channel = (await list('channels', { part: 'snippet,contentDetails', forHandle: handle })).items?.[0];
      if (!channel || channel.snippet.publishedAt >= BEFORE) { console.log(`@${handle}: skipped, ${channel ? 'too new' : 'not found'}`); continue; }
      const ids = [], videos = [];
      for (let i = 0, pageToken; i < PAGES; i++) {
        const page = await list('playlistItems', { part: 'contentDetails', playlistId: channel.contentDetails.relatedPlaylists.uploads, ...pageToken && { pageToken } });
        ids.push(...(page.items ?? []).map(x => x.contentDetails).filter(x => x.videoPublishedAt < BEFORE).map(x => x.videoId));
        if (!(pageToken = page.nextPageToken)) break;
      }
      for (let i = 0; i < ids.length; i += 50) videos.push(...(await list('videos', { part: 'snippet,contentDetails,status,statistics,liveStreamingDetails', id: ids.slice(i, i + 50).join(',') })).items ?? []);
      channels.push({ id: channel.id, videos });
      console.log(`@${handle}: ${channel.snippet.title}, ${Math.min(PER_CHANNEL, videos.filter(usable).length)} videos`);
    }
    writeFileSync(OUT, source(pick(channels)), { flag: 'wx' });
    console.log('Wrote src/video-alphabet.js. Read the names above: if one is not who you expect, take it out of the list, delete the file and run this again. Do that before saving any record.');
  } finally { console.log(`Quota used: ${units} units.`); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exitCode = 1; });
