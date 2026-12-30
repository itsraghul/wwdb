# World’s Worst Database spec

Dec 29, 2026 · @Raghul

The World’s Worst Database (WWDB) is one key-value API that stores your data in your own accounts as chess games, odd playlists, 3 a.m. meetings, pixel art and shuffled cards. The data must hide in something native to the platform, never in a text box. Version 1 ships five backends, keeps data private by default and caps every user at 64 KB.

## Product

A user connects an account, picks a silly format, saves a record and watches it turn into something absurd. The joke is the medium. The storage underneath has to work.

1. **Try it with no login.** Type a record and see it in all five formats side by side.
2. **Connect an account.** Sign in to Lichess, Google or Trello with the narrowest permission available.
3. **Save.** The page shows the pieces being written, one slow request at a time.
4. **Read it back.** Every chunk is checked, decrypted and reassembled.
5. **Compare.** The leaderboard ranks backends by how badly they perform.
6. **Leave.** One button deletes the stored objects, revokes access and forgets the account.

**Out of scope for v1:** real customer data, shared databases, file hosting, public links to stored blobs, queries beyond key lookup, and any platform that lacks an official write API.

**The gap:** single-platform jokes are well covered. [Infinite Storage Glitch](https://github.com/DvorakDwarf/Infinite-Storage-Glitch) uses YouTube and [WhenFS](https://github.com/lvkv/whenfs) uses Google Calendar. A limited search found no project that puts many of these behind one API with a benchmark board.

## Architecture

The browser does nearly all the work, so WWDB never holds readable data or the user’s key.

```mermaid
flowchart LR
  subgraph B[User browser]
    API[Database API<br>put, get, delete, list] --> E[Encrypt<br>chunks, AES-256-GCM]
    E --> C[Codec<br>moves, videos, colours]
    C --> Q[Write queue<br>obeys platform limits]
    Q --> M[Manifest<br>chunks for each key]
  end
  B -->|direct call, token stays in browser| P[User-owned accounts<br>Lichess, YouTube, Calendar, Sheets, Trello]
```

- **Frontend:** Angular single-page app. The core is a framework-free TypeScript package, so a command-line version can reuse it.
- **Server:** static hosting only. The five launch backends are planned as direct browser calls, so WWDB stores no login tokens.
- **To prove in phase 2:** browser login and cross-origin calls for Google and Trello. Lichess documents both. If one fails, add a proxy on a free plan with no card attached, or drop that platform.

**Zero-cost rule:** v1 must run for $0. Use a separate Google Cloud project with no billing account linked, never enrol it in the Scaled Tier, and host the static site on a free plan. When a quota runs out, the app stops and says so. [Standard Tier use never creates Google Cloud charges](https://developers.google.com/workspace/drive/api/guides/quotas).

## Launch backends

Five backends ship in v1. Each hides data in something people already recognise.

| Backend | What people see | Where the data hides | Login permission | Published limit |
| --- | --- | --- | --- | --- |
| Lichess | A chess game in a private study | Which move is played | `study:read`, `study:write` | [30 new studies a day](https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study.yaml), 64 chapters each, one request at a time |
| YouTube | A strange private playlist | Which of 256 videos comes next | YouTube account management | [10,000 units a day for the whole app, 50 per video added](https://developers.google.com/youtube/v3/determine_quota_cost) |
| Google Calendar | A separate calendar of odd meetings | Start time | `calendar.app.created` | [600 requests a minute per user](https://developers.google.com/workspace/calendar/api/guides/quotas) |
| Google Sheets | Pixel art | Cell colours | `drive.file` | [60 writes a minute per user](https://developers.google.com/workspace/sheets/api/limits) |
| Trello | A shuffled deck of 52 cards | Card order | Read and write | [100 requests per 10 seconds per user token](https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/) |

**YouTube is a showpiece.** The daily quota is shared by everyone using the app and covers about 200 videos. Offer it as a demo, or let people bring their own Google project.

**Use Lichess studies, not game import.** Imported games are [public](https://lichess.org/paste), and the API offers no documented way to delete them. A study can be private, and its chapters can be deleted. Always send `visibility=private`, because the official spec contradicts itself on the default.

**Chess.com is out.** Its public API is [read-only](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it).

**Calendar stores one byte per meeting.** Byte value × 5 gives the minutes after midnight, and the day gives the order. Titles are decoration.

## Data format

Every backend stores the same encrypted chunk. Only the disguise changes.

| Part | Size | Purpose |
| --- | --- | --- |
| Version | 1 byte | Lets the format change later |
| Nonce | 12 bytes | Random for every chunk |
| Ciphertext | Same as input | The record piece, encrypted |
| Tag | 16 bytes | Detects tampering or damage |

- **Key:** made from the user’s passphrase with a random per-database salt. It never leaves the browser. A lost passphrase means lost data.
- **Binding:** encrypt with the database ID, key, version and chunk number as associated data, so chunks can’t be swapped.
- **Chunk ID:** SHA-256 of the encrypted chunk, checked on every read.
- **Manifest:** maps each key to its ordered chunks, platform object IDs and codec.
- **Root:** points to the newest manifest and carries a generation number.

### Write order

1. Write all chunks.
2. Write the new manifest.
3. Write the new root.
4. Delete unused chunks where the platform allows it.

A crash before step 3 leaves the old version intact. If two tabs save together, the page detects the generation conflict and asks the user to retry.

### Codecs

| Codec | Rule | Capacity |
| --- | --- | --- |
| Chess | Treat bytes as one number; the remainder picks from the sorted legal moves | 4.4 bits a half-move, about 150 bytes a game (measured) |
| Playlist | A fixed list of 256 videos; byte value picks the video | 1 byte a video |
| Calendar | Byte × 5 = minutes after midnight, one meeting a day | 1 byte a meeting |
| Pixel art | Three bytes become the red, green and blue of a cell | 3 bytes a cell |
| Card deck | Treat 28 bytes as one number; it picks one ordering of 52 cards | 28 bytes a deck |

Encryption adds 29 bytes to each chunk, and the manifest needs space too. On YouTube and Calendar, store one record per playlist or calendar and name it with a keyed hash of the record key. The platform’s own list then replaces the manifest.

Videos can disappear, so keep two spares for each of the 256 playlist entries and record the alphabet version.

### Adapter interface

```ts
interface Backend {
  id: string;
  capabilities: {
    maxChunkBytes: number;
    maxWritesPerHour: number;
    maxBytesPerDay: number;
    canDelete: boolean;
    isPrivate: boolean;
    runsInBrowser: boolean;
  };
  connect(): Promise<void>;
  disconnect(): Promise<void>; // revokes access where supported
  write(chunk: Uint8Array): Promise<string>; // returns the object ID
  read(objectId: string): Promise<Uint8Array>;
  remove(objectId: string): Promise<void>;
  readRoot(): Promise<Root | null>;
  writeRoot(next: Root, expectedGeneration: number): Promise<void>;
}
```

The existing `chessdb.mjs` prototype already covers the chess codec, encryption and root index. Its Lichess connector uses game import and must move to private studies.

## Accounts and safety

Users connect only their own accounts, and WWDB stays far below each platform’s limits.

| Platform | Login | Before a public launch |
| --- | --- | --- |
| Lichess | PKCE with no app registration; tokens last about a year and don’t refresh | Ask Lichess whether they’re comfortable with it |
| Google Sheets | Short-lived browser token | [Basic app verification](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) |
| Google Calendar | Short-lived browser token | Confirm the scope’s class in Cloud Console; developers report it as sensitive |
| YouTube | Short-lived browser token | Confirm the scope’s class and check the YouTube API terms |
| Trello | User-approved token | Confirm browser login and token expiry options |

Google’s testing mode allows 100 listed users, and their access expires after 7 days. That is enough for a private beta.

### Hard limits

- 64 KB per user in total, and 4 KB a day per backend.
- One request at a time per backend. On a 429, wait as told, or at least a minute.
- Never retry after a suspension, rotate accounts or split data across accounts to gain quota.
- Text records only. No file upload, public blob links or executable content.
- Sample customers by default, with a clear warning before a user types their own data.

### Tokens and privacy

- Keep browser tokens in memory by default. Offer “stay connected” as a choice.
- Never send tokens to WWDB servers or write them to logs.
- **Disconnect** offers to delete stored objects first, then revokes access and removes tokens.
- Encrypted personal data can still count as personal data under GDPR and India’s DPDP Act. Get legal advice before allowing real records.

**Consent text:** “This is a joke database. Your account could be limited or suspended. Never store anything private or anything you can’t lose.”

## Leaderboard and RAID

The leaderboard celebrates failure, so the slowest backend wins. These are ceilings at full published quota. WWDB itself runs far slower because of its daily cap.

| Backend | Basis | Time to store 1 GB |
| --- | --- | --- |
| Google Calendar text (reference only, not in v1) | WhenFS’s reported 400 bytes a second | About 29 days |
| Lichess private studies | 1,920 games a day × 150 bytes | About 9.5 years |
| YouTube playlist | 200 one-byte entries a day | About 13,700 years |

The board also tracks read time, API calls per byte, chunks still readable after 30 and 90 days, and a user-voted humiliation score.

**RAID modes, after v1**

- **Mirror:** the same chunk goes to Lichess and Drive. Either copy can restore it.
- **Parity:** split across three platforms so any two can rebuild the record.
- **Chaos button:** disconnect one platform live and watch the record survive.

## Build plan

Each phase can be shown publicly on its own, and login work starts only after the joke lands without it.

| Phase | Build | Done when |
| --- | --- | --- |
| 1. No login | Five codecs and the side-by-side page (prototype done) | Random records survive a round trip in every format and damage is detected |
| 2. Google Sheets | Pixel art, login, disconnect | A fresh browser restores a record with only the passphrase |
| 3. Trello | Card decks | Card order survives a reload, and a moved card is detected |
| 4. Lichess | Private studies, slow write queue | Data restores after a reload, chapters delete, and no 429 appears at the daily cap |
| 5. Calendar | Meetings in a separate calendar | Deleting that calendar removes everything and leaves the user’s own events untouched |
| 6. YouTube | Private playlists | The app stops cleanly before the shared quota runs out |
| 7. Launch | Leaderboard, consent, abuse contact | Each platform’s terms and limits are rechecked |

**Tests every backend must pass**

- Empty records, emoji, and records larger than one chunk.
- A crash after each write step.
- A missing, edited or reordered chunk is detected and never returned as good data.
- A wrong passphrase fails cleanly.
- Revoked access and rate limits show a useful message.

## All 58 platforms

The research covered 58 options: 6 are in v1, 27 can come later, 2 suit self-hosting and 23 should not be built. “Check” means the detail wasn’t confirmed in official documentation.

### Launch: 6

| Platform | Encoding |
| --- | --- |
| No-login page | All five formats, shown locally |
| Lichess private studies | Chess moves |
| YouTube playlists | Video choice |
| Google Calendar | Meeting start times |
| Google Sheets | Cell colours |
| Trello | Card order |

### Later: 27

**Native disguise: best fit for the idea**

| Platform | Encoding | What to settle first |
| --- | --- | --- |
| Google Forms | Quiz answers A to D, 2 bits a question | Check scope class |
| Google Contacts | Phone numbers of fake people | Clutters a real address book |
| Online Go Server | Go moves, up to about 8.5 bits each | Check write access and terms |
| Google Docs or Slides | Shape positions and colours | Pick a size cap |
| Todoist | Due dates | Check limits |
| Microsoft To Do, OneNote, Outlook | Due dates or meeting times | Check Graph limits |
| GitHub commit graph | Green squares as bits | Bulk activity rules |
| Figma | Rectangle colours | Plugin likely needed |
| Google Photos | Image colours | Check current API access |
| SoundCloud | Modem noises | Check API access |
| Imgur or Flickr | Image colours | Often public; check terms |

**Text in disguise: works, but less funny**

| Platform | Encoding | What to settle first |
| --- | --- | --- |
| Notion | Emoji blocks | Needs a server for login |
| Google Drive hidden app folder | An index the user can’t see | Useful for storing the root |
| Google Drive filenames | Empty files with meaningful names | Test the length limit |
| GitHub issues | One issue per record | Bulk activity rules |
| GitHub secret gists | A file per record | Secret links aren’t truly private |
| Google Tasks | Task titles | Reported as a sensitive scope |
| YouTube captions | Subtitles | High quota cost per upload |
| GitLab | Issues or snippets | Check limits |
| Docker image labels | Key-value labels | Check registry rules |
| DNS TXT records | Text on your own domain | Public; own domain only |
| Airtable | Rows | Check limits; almost sensible |
| Slack | Messages to yourself | Workspace admin rules and retention |
| Discord | Messages in your own server | Policy risk; attachment links expire |
| Telegram | Files in a private chat | Check automation rules |
| Bluesky | Custom records | Everything is public |
| Roblox data stores | Values inside a game | Works too well to be funny |

### Self-host only: 2

| Platform | Encoding | Why |
| --- | --- | --- |
| Spotify | Track order as digits | [Five test users, and the owner needs Premium](https://techcrunch.com/2026/02/06/spotify-changes-developer-mode-api-to-require-premium-accounts-limit-test-users/) |
| Strava | Private GPS art | Reported limit of 1 to 10 athletes, plus a subscription |

### Do not build: 23

| Platform | Reason |
| --- | --- |
| Chess.com | Read-only API |
| Lichess game import | Public, with no documented API delete |
| Lichess broadcasts | Public fake tournaments |
| Gmail | Restricted access and a costly security review |
| Google Keep | No suitable consumer API (check) |
| Google Maps lists | No public write API (check) |
| YouTube data videos | Terms risk |
| GitHub Actions cache | Misuses build infrastructure |
| npm and PyPI | Pollutes public registries |
| Certificate logs | Public and permanent |
| Last.fm | Pollutes listening data |
| Mastodon | Burdens volunteer servers |
| Reddit | Closed to new API requests, per secondary reports |
| X | Public, and reported at $0.015 a post |
| Nostr | Burdens public relays |
| Tumblr and Pinterest | Public clutter |
| Scratch | A children’s platform with no official write API |
| Wikipedia and OpenStreetMap | Damages shared public resources |
| Internet Archive and Pastebin | Burdens a non-profit; public clutter |
| Blockchains and IPFS | Cost, permanence or public clutter |
| Ping, DNS cache, email bounces | Uses strangers’ infrastructure |
| Steam, Mario Maker, Minecraft Realms | No general write API |
| Desmos and GeoGebra | No public write API (check) |

## Open questions

- [ ] Will Lichess accept a capped version of this?
- [ ] Are the Calendar and YouTube permissions classed as sensitive in Google Cloud Console?
- [ ] Do Google Calendar’s 5-minute start times survive time zones and daylight saving? Test in UTC.
- [ ] Do Sheets and Trello return exact colours and card order after a reload?
- [ ] Do the YouTube API terms allow playlists used this way?
- [ ] Are the name and domain free?

## Sources

Limits were researched in December 2026. Recheck them before each launch.

- [Lichess API](https://lichess.org/api) and [terms](https://lichess.org/terms-of-service)
- [Lichess study API reference copy](https://apis.io/apis/lichess/lichess-studies-api/), used for the 64-chapter limit
- [Google Calendar scopes](https://developers.google.com/workspace/calendar/api/auth), [events](https://developers.google.com/workspace/calendar/api/v3/reference/events) and [quotas](https://developers.google.com/workspace/calendar/api/guides/quotas)
- [Google Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [GitHub limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) and [acceptable use](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies)
- [Notion limits](https://developers.notion.com/reference/request-limits)
- [Spotify changes](https://techcrunch.com/2026/02/06/spotify-changes-developer-mode-api-to-require-premium-accounts-limit-test-users/), [Strava changes](https://sahha.ai/blog/strava-api-changes-2026/), [Reddit closure](https://fetchlayer.dev/blog/reddit-api-closed-2026) and [X pricing](https://woopsocial.com/blog/x-api-pricing), all secondary reports
- [YouTube caption costs](https://www.upload-post.com/youtube-api/), secondary
