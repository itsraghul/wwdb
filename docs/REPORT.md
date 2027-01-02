# World's Worst Database: project report

As of 2 January 2027.

## Summary

- **Idea:** one key-value API that hides encrypted records in things people recognise: chess moves, playlists, meeting times, pixel art and card order.
- **State:** all thirteen connectors, one app and RAID are built and pass their tests against simulators. **None has saved anything on a real platform.** YouTube is paused for real accounts.
- **Cost:** the v1 plan runs for $0. See [COSTS.md](COSTS.md).
- **Next:** try each platform with a real account. See [ROADMAP.md](ROADMAP.md).

## Where it came from

An Instagram reel joked that every customer was stored as a chess game on chess.com. The trick is real, but Chess.com's public API is [read-only](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it), so apps can't save games there. Lichess allows it, and [WintrCat's version](https://github.com/WintrCat/chessencryption) used Lichess.

## How each format stores data

| Format | Rule | Capacity | Example: 25-byte record |
| --- | --- | --- | --- |
| Chess | Bytes become one number. At each turn, the remainder after dividing by the number of legal moves picks the move | About 4.4 bits a half-move, 150 bytes a game | 47 moves |
| Playlist | A number picks the next video from those not used yet | Just under 1 byte a video, 209 bytes a playlist | 28 videos |
| Calendar | Byte × 5 = minutes after midnight, one meeting a day | 1 byte a meeting | 28 meetings |
| Pixel art | Three bytes become red, green and blue | 3 bytes a cell | 10 cells |
| Card deck | A number picks one ordering of 52 cards | 28 bytes a deck | 1 deck |

Later formats, without an example:

| Format | Rule | Capacity |
| --- | --- | --- |
| Slide deck | A shape's type, its colour and how far it sits from its place | 2 bytes a shape |
| Empty folders | The second in which each folder was made and changed | 6 bytes a folder |
| Chores | The minute a chore is due, and its priority | 3 bytes a chore |
| Rewards | A price in gold | 6 bytes a reward |
| Empty scripts | Whether a file may run | 1 bit a file |

The examples come from the side-by-side prototype, which adds 3 bytes for length and checksum. Real encryption adds 29 bytes a chunk, so real records are bigger.

Chess measurements, using random data and games capped at 300 half-moves:

| Input | Half-moves | Bits each | Games |
| --- | --- | --- | --- |
| 16 bytes | 27.5 | 4.65 | 1 |
| 100 bytes | 172.3 | 4.64 | 1.07 |
| 256 bytes | 464.7 | 4.41 | 2.17 |
| 1 KB | 1,859 | 4.41 | 7.5 |
| 10 KB | 19,137 | 4.28 | 68 |

## Platform findings

58 options were reviewed: 6 in v1 (five platforms and the no-login page), 27 later, 2 self-host only and 23 rejected. The full list is in [SPEC.md](SPEC.md) and [platforms.csv](../data/platforms.csv).

- **Lichess:** use private studies. Imported games are [public](https://lichess.org/paste), with no documented API delete. Lichess runs on donations, so ask them before launch.
- **YouTube:** a showpiece only. All users share about 200 playlist adds a day.
- **Calendar:** use a separate calendar. Its permission may need extra Google review.
- **Sheets:** the easiest start. The `drive.file` permission is non-sensitive, and [batch updates are atomic](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate).
- **Trello:** 52 cards fit well inside the rate limit.

## Limits

"Official" means the platform's own documentation. Recheck third-party figures before relying on them.

| Platform | Limit | Value | Source |
| --- | --- | --- | --- |
| Lichess | New studies a day | 30 | [Official](https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study.yaml) |
| Lichess | Chapters per study | 64 | [Official](https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-studyId-import-pgn.yaml) |
| Lichess | Chapters imported a day | 1,000 a user; undocumented, so it can change | [Lichess source code](https://github.com/lichess-org/lila/blob/master/modules/web/src/main/Limiters.scala) |
| Lichess | Concurrent requests | 1; wait at least a minute after a 429 | [Official](https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/lichess-api.yaml) |
| Lichess | Access token life | About a year, no refresh tokens | [Official](https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/lichess-api.yaml) |
| YouTube | Daily quota for the whole project | 10,000 units | [Official](https://developers.google.com/youtube/v3/determine_quota_cost) |
| YouTube | Add a video to a playlist, or create a playlist | 50 units each | [Official](https://developers.google.com/youtube/v3/determine_quota_cost) |
| Google Sheets | Reads and writes | 60 each a minute per user, 300 each per project | [Official](https://developers.google.com/workspace/sheets/api/limits) |
| Google Sheets | Recommended request size | 2 MB or less | [Official](https://developers.google.com/workspace/sheets/api/limits) |
| Google Calendar | Requests | 600 a minute per user, 10,000 per project | [Official](https://developers.google.com/workspace/calendar/api/guides/quotas) |
| Google Calendar | Event description size | Not stated in the event reference | [Official](https://developers.google.com/workspace/calendar/api/v3/reference/events) |
| Google Drive | drive.file and drive.appdata scopes | Non-sensitive, basic verification | [Official](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) |
| Google Calendar | calendar.app.created scope | Reported as sensitive; confirm in Cloud Console | [Third party](https://github.com/raulinns/Horus/issues/19) |
| Trello | Requests | 100 per 10 seconds per token, 300 per key | [Official](https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/) |
| Google Forms | Reads and writes | 390 and 150 a minute per user, 975 and 375 per project | [Official](https://developers.google.com/workspace/forms/api/limits) |
| Visualizer | Free account | 10 new shots in 24 hours, 10 requests a minute, 200 reads a day, and shots leave the list after a month | [Visualizer source code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/access.rb#L14-L18) |
| Online-Go | Requests | None published. Staff once gave 1 SGF download a second | [Forum](https://forums.online-go.com/t/can-we-get-an-sgf-database-dump/38837) |
| Online-Go | Login life | 30 days | [Official](https://docs.online-go.com/oauth2.html) |
| Google Slides | Writes | 60 a minute per user | [Official](https://developers.google.com/workspace/slides/api/limits) |
| Todoist | Open tasks and sections in a project | 300 and 20, on every plan | [Official](https://www.todoist.com/help/articles/usage-limits-in-todoist-e5rcSY) |
| Todoist | Commands in one request | 100 | [Official](https://developer.todoist.com/api/v1/) |
| Habitica | Requests | 30 a minute per user | [Habitica source code](https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/rateLimiter.js) |
| GitHub | Files in a folder | 3,000 recommended | [Official](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits) |
| GitHub | Content-creating requests | 80 a minute, 500 an hour | [Official](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) |
| Notion | Requests | 180 a minute; 600 on Business and Enterprise | [Official](https://developers.notion.com/reference/request-limits) |
| Spotify | Test users per app | 5, and the owner needs Premium | [Third party](https://techcrunch.com/2026/02/06/spotify-changes-developer-mode-api-to-require-premium-accounts-limit-test-users/) |
| Strava | Athletes per app | 1, or 10 after self-serve upgrade; subscription needed | [Third party](https://sahha.ai/blog/strava-api-changes-2026/) |
| X | Price per post | $0.015 | [Third party](https://woopsocial.com/blog/x-api-pricing) |

Speeds measured on the simulators are in [BENCHMARK.md](BENCHMARK.md).

## Prior art

- [Infinite Storage Glitch](https://github.com/DvorakDwarf/Infinite-Storage-Glitch): files as YouTube videos.
- [WhenFS](https://github.com/lvkv/whenfs): files in Google Calendar descriptions.
- [Harder Drives](http://tom7.org/harder): storage in pings and Tetris boards.
- [awesome-cloud-storage-abuse](https://github.com/boehs/awesome-cloud-storage-abuse): a wider list.

A limited search found no project offering many of these behind one API with a benchmark board. Check the name and domain before launch.

## What has and hasn't been proven

| Claim | Evidence |
| --- | --- |
| All codecs round trip | Automated tests in `test/` |
| The Sheets connector encrypts, restores, detects damage and handles clashes | Automated tests against a stand-in for Google |
| The Sheets app works in a browser | Clicked through with the same stand-in |
| Google login, browser calls and exact colours on real Sheets | **Not tested** |
| The Lichess connector encrypts, restores, detects damage, and handles clashes and cut-off saves | Automated tests against a stand-in for Lichess |
| The Lichess app works in a browser | Clicked through with the same stand-in |
| Lichess's real study export can be read | One public study (9 chapters) read correctly on 29 December 2026 |
| Lichess login opens, and Lichess allows calls from a browser page | Checked on real Lichess, without signing in |
| Saving, privacy and exact moves on real Lichess | **Not tested** |
| Trello, Calendar and YouTube connectors | Automated tests against simulators written from the official documentation. **Not tested** on the real platforms |
| No saved record is lost under random faults, damage and several windows | Long random runs on the simulators (`scripts/soak.mjs`). Not a proof about the real platforms |
| One record survives losing a platform (RAID) | Automated tests, a random test with cut-off saves and damage, and a run in a real browser. Simulators only |
| Slides, Drive, Todoist, Habitica and GitHub connectors | Automated tests and long random runs against simulators written from the documentation or source code. **Not tested** on the real platforms |
| The app with all thirteen platforms | Used in a real browser in practice mode. Real logins were only tried against stand-ins |

## Risks

| Risk | Response |
| --- | --- |
| A platform limits or suspends an account | Own account only, small caps, one request at a time, clear warning |
| People store real personal data | Sample data by default, legal advice before allowing real records |
| Someone hides harmful content | Text only, 64 KB cap, no public links |
| A playlist video disappears | Two spares per entry and a versioned video list |
| Calendar times shift with time zones | Write and read in UTC, and test daylight saving |
| Limits or prices change | Recheck before each launch |
