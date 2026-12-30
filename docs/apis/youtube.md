# YouTube Data API v3

Facts for the YouTube connector and for `sim/youtube.js`. Read from Google's pages on 2026-12-29 (API description revision 20261222). Nothing here was tested with a real account.

**Open** means the documentation does not say. **Not official** means the source is not Google documentation.

## What could stop the plan

1. **Wrong counts on accounts with more than 50 playlists.** There, WWDB believes the list of playlists only if it holds as many as `pageInfo.totalResults` says. If that total is always wrong, WWDB can't open. See [Counts](#counts). Test this on a real account.
2. **One or two records a day, for everyone together.** Each video is one insert of 50 units, out of 10,000 units a day per Google Cloud project. A 100-byte record takes up to 138 videos.
3. **Terms.** No rule found names this use, but several general rules point against it. See [Terms](#terms).

## Calls

Base address `https://youtube.googleapis.com/youtube/v3/`. The older `https://www.googleapis.com/youtube/v3/` still answers. Old reference links redirect to the ones below.

| Call | Request | Cost | Reply |
| --- | --- | --- | --- |
| [playlists.insert](https://developers.google.com/youtube/data/reference/rest/v3/playlists/insert) | `POST playlists?part=snippet,status`, body `snippet.title` (required), `snippet.description`, `status.privacyStatus` | 50 | The playlist, with `id` |
| [playlists.list](https://developers.google.com/youtube/data/reference/rest/v3/playlists/list) | `GET playlists?part=snippet&mine=true&maxResults=50&pageToken=` | 1 a page | `items[]`, `nextPageToken`, `pageInfo` |
| [playlists.update](https://developers.google.com/youtube/data/reference/rest/v3/playlists/update) | `PUT playlists?part=snippet`, body `id` and `snippet.title` (both required) | 50 | The playlist |
| [playlists.delete](https://developers.google.com/youtube/data/reference/rest/v3/playlists/delete) | `DELETE playlists?id=`, no `part`, no body | 50 | 204, empty |
| [playlistItems.insert](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/insert) | `POST playlistItems?part=snippet`, body `snippet.playlistId`, `snippet.resourceId.kind` = `youtube#video`, `snippet.resourceId.videoId`, optional `snippet.position` | 50 | The item, with `id` |
| [playlistItems.list](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems/list) | `GET playlistItems?part=snippet&playlistId=&maxResults=50&pageToken=` | 1 a page | `items[]`, `nextPageToken`, `pageInfo` |

- `part` is required everywhere except delete. In a write it must include `snippet` and every other part present in the body.
- `maxResults` is 0 to 50, default 5. There is no way to insert several items in one call.
- `playlists.list` takes exactly one of `mine`, `id` (up to 50) or `channelId`. `mine=true` is how a fresh browser finds its playlists. `mine=false` is an error.
- `playlistItems.list` takes exactly one of `playlistId` or `id`.
- [Playlist fields](https://developers.google.com/youtube/data/reference/rest/v3/playlists): title 1 to 150 characters, description up to 5,000. Neither may hold HTML tags; [Help](https://support.google.com/youtube/answer/10232933) also bans `<`, `>` and U+2028. New playlists are private by default.
- **Open:** the order of `playlists.list`, and how soon a change shows up in a list.

## Errors

Shape: `{ error: { code, message, errors: [{ domain, reason, message }] } }`. A real refused request on 2026-12-29 also had `error.status`. Decide on `reason`. All from the [error list](https://developers.google.com/youtube/data/reference/rest/v3/errors).

| Reason | Status | When |
| --- | --- | --- |
| `quotaExceeded` | 403 | No units left today |
| `rateLimitExceeded` | 403 | Too fast. Wait and retry |
| `authError`, `expired`, `required`, `authorizationRequired` | 401 | Bad, expired or missing login |
| `youtubeSignupRequired` | 401 | The Google account has no YouTube channel |
| `insufficientPermissions` | 403 | The login lacks the permission |
| `videoAlreadyInPlaylist` | 409 | Repeated video |
| `playlistContainsMaximumNumberOfVideos` | 403 | Playlist full |
| `maxPlaylistExceeded` | 400 | Channel has too many playlists |
| `playlistNotFound`, `videoNotFound` | 404 | Gone or wrong id |
| `playlistForbidden`, `playlistItemsNotAccessible` | 403 | Not yours |
| `playlistTitleRequired`, `invalidPlaylistSnippet` | 400 | Bad title or description |
| `RATE_LIMIT_EXCEEDED` | 429 | Creating public or unlisted playlists too fast |
| `conflict` | 409 | Clash with a change at the same moment |

So a 403 can mean "wait", "come back tomorrow" or "never".

## Repeats

- For: the [revision history](https://developers.google.com/youtube/data/revision_history), entry of 2 November 2016, says inserting a repeated video no longer fails, and that playlists in general allow repeats.
- Against: today's [error list](https://developers.google.com/youtube/data/reference/rest/v3/errors) has `videoAlreadyInPlaylist` (409) for `playlistItems.insert`, with no exception. The revision history does not mention its return.
- **Open:** which one is true, and whether it depends on the playlist.
- **WWDB doesn't depend on the answer.** `src/codecs/setlist.js` never uses a video twice in a playlist, and its tests run with `duplicates: false`.
- **Not official:** two GitHub reports ([1](https://github.com/tarodo/clouder-core/pull/478), [2](https://github.com/nghiep-pham-ecosys/lab-to-prod/issues/78)) describe a 409 on the first insert into a playlist created moments before.

## Quota

- [10,000 units a day](https://developers.google.com/youtube/data/determine_quota_cost) for a project, covering every call above. Since [1 June 2026](https://developers.google.com/youtube/data/revision_history) `search.list` and `videos.insert` have their own allowance of 100 calls each. WWDB uses neither.
- Google [may change the default](https://developers.google.com/youtube/data/getting-started). It can also cut the quota of a project [unused for 90 days](https://developers.google.com/youtube/terms/developer-policies).
- Resets at midnight Pacific Time, which is 07:00 or 08:00 UTC. Not midnight UTC.
- Wrong requests cost at least 1 unit. **Open:** whether a failed insert costs the full 50, and whether a request refused for quota counts.
- Saving a record as `n` videos over an old version costs `50n + 150` units plus reads: create, `n` inserts, rename, delete. A 50-byte record takes up to 82 videos, or about 4,250 units, so two saves a day. A 100-byte record takes about 7,050, so one.
- More quota needs a [compliance audit](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits).

## Limits

- **Items in a playlist: open.** The error exists, the number is not given. An [old Java library page](https://developers.google.com/resources/api-libraries/documentation/youtube/v3/java/latest/com/google/api/services/youtube/model/Playlist.html) says 200, but it also says playlists are public by default, which is no longer true. 5,000 is widely repeated but **not official**; Google's Help gives 5,000 only for what the [Liked videos](https://support.google.com/youtube/answer/6083270) list displays.
- **Playlists in a channel: open.** The error exists, the number is not given.
- **New playlists a day:** [Help](https://support.google.com/youtube/answer/57792) mentions a daily limit for public ones, without the number. Nothing found for private ones, apart from quota.

## Renaming with playlists.update

- Needs `id` and `snippet.title`.
- Cleared if left out: `snippet.description`, `snippet.defaultLanguage`, `localizations`.
- Kept if left out: `status.privacyStatus`, `status.podcastStatus`.

So `part=snippet` with the id and new title is enough, and the playlist stays private.

## Counts

- Both list calls return [`pageInfo.totalResults`](https://developers.google.com/youtube/v3/docs/playlists/list), "the total number of results in the result set".
- Pages can shift while they are read. If a playlist on page 1 is deleted before page 2 is requested, the first one on page 2 is skipped. When the playlists take more than one page, WWDB therefore needs the same total on every page and that many different ids, and reads them again if not.
- WWDB ignores the total when the playlists fit on one page, and always for videos. The size in the playlist's name and the encryption already catch a missing video.
- **Open:** whether the total is always exact, and whether it counts deleted or private videos that the list leaves out.

## Order

- `snippet.position` counts from 0. An insert may set it if the playlist is sorted by hand. Otherwise the error is `manualSortRequired`.
- **Open:** where an item goes without a position, how a playlist made through the API is sorted, and whether `playlistItems.list` returns items by position. Sort by `position` and check that it runs 0, 1, 2 with no gaps. Reading back before the rename catches the rest.

## Deleted and private videos

- The item is still described as part of the playlist. Its [title and description](https://developers.google.com/youtube/data/reference/rest/v3/playlistItems) become fixed "Deleted video" or "Private video" texts.
- Left out: `snippet.videoOwnerChannelTitle`, `snippet.videoOwnerChannelId`, `contentDetails.videoPublishedAt`.
- `snippet.resourceId.videoId` and `contentDetails.videoId` are not listed as left out. That suggests old records stay readable, but Google does not promise it.
- Adding a video that is gone fails with `videoNotFound`. WWDB then uses one of that video's two spares, at the cost of one more insert.
- **Open:** whether an item can vanish from the list altogether.

## Login, cost and browser use

- Write calls accept `youtube`, `youtube.force-ssl` or `youtubepartner` (all under `https://www.googleapis.com/auth/`). List calls also accept `youtube.readonly`. **Use `https://www.googleapis.com/auth/youtube`.** In the [API description](https://www.googleapis.com/discovery/v1/apis/youtube/v3/rest), `force-ssl` opens everything `youtube` does, plus comments and captions. No permission covers playlists alone: this one lets the app manage the whole YouTube account.
- **Sensitive: almost certainly.** Google names deleting a YouTube video as an [example of a sensitive permission](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification). The label for each scope shows only in Cloud Console, which was not checked.
- Unverified apps show a warning and stop at [100 users for the life of the project](https://support.google.com/cloud/answer/15549945). In Testing status, consent lasts 7 days.
- Personal mode, for the project owner's own account only, needs no verification and has neither limit.
- **Cost:** no price appears on any YouTube API page; use is limited by quota, not money. **Open:** no page read says outright that it works without a billing account. [General help](https://support.google.com/googleapi/answer/6158867) says only some Google APIs charge and need billing.
- **Browser:** works across origins. Google's [login guide](https://developers.google.com/identity/protocols/oauth2/javascript-implicit-flow) shows API calls made this way. A real preflight on 2026-12-29 from `http://localhost:5175` allowed GET, POST, PUT and DELETE with `Authorization` and `Content-Type`. The error reply carried the header too. Tested without a login, so only errors were seen.

## Terms

Sources: [Developer Policies](https://developers.google.com/youtube/terms/developer-policies) (section letters below), [Terms of Service](https://developers.google.com/youtube/terms/api-services-terms-of-service), [compliance guide](https://developers.google.com/youtube/terms/developer-policies-guide). This is a reading, not legal advice. The general YouTube terms for users were not read.

**Storing data in playlists.** No rule found allows or forbids it by name. It looks risky:

- III.I bans misuse of the API, and automated actions without the user's specific consent.
- III.E.4 bans using API data to create new or derived data. Turning a playlist back into a record may count.
- III.D.2 says users must not be surprised by hidden features, and III.H bans hiding API use from YouTube. The disguise must be a joke the user is in on, and openly described.
- III.C says each YouTube action must be recognisable as one, started by the user, and kept separate from the app's own features.
- YouTube may audit, cut quota or end access.

**Several Google projects for more quota: prohibited.** III.D.1 requires exactly one project for each app. Terms section 15 bans getting around quotas, and the compliance guide names splitting use over projects. Separate projects for development and production are fine. Asking every user to bring their own project is not addressed, but it has the same effect, so do not advertise it as a way to get more quota. III.D.1 also bans publishing API credentials in open source projects.

**Required in the app:**

- A link to the [YouTube Terms of Service](https://www.youtube.com/t/terms), and terms of use saying that users agree to them.
- A privacy policy that users accept before using the YouTube part. It must say the app uses YouTube API Services, link the [Google Privacy Policy](http://www.google.com/policies/privacy), explain what is read, kept (including on the device) and shared, link [Google's access page](https://security.google.com/settings/security/permissions), and give a contact.
- An easy way to disconnect that revokes the token at once and deletes what was kept, within 7 days.
- A clear statement, before each change, of what will be created or deleted, in which channel, and with which visibility.
- No YouTube data kept for more than 30 days without refreshing it.
- YouTube branding wherever YouTube content is shown.

## Where the simulator has to guess

| Open point | What `sim/youtube.js` does |
| --- | --- |
| Repeats | Allowed. `duplicates: false` refuses them, and WWDB's tests use that |
| Total in a list | Always exact |
| Items in a playlist | 200, the only number on a Google page. `maxItems` changes it |
| Playlists in a channel | No limit. `maxPlaylists` sets one |
| Cost of a failed call | Full price. No charge for a bad login, for a call refused for quota, or for injected trouble |
| Insert without a position | Goes last |
| List order | Items by position, playlists newest first |
| Visibility of changes | At once |
| Reason codes for a wrong `part`, a missing filter or a missing update `id` | The closest documented code |
| Error `domain` | `global`, `youtube` or `youtube.quota`, because it is not documented |
| Shape of a video id | 11 letters, digits, `-` or `_`. Not documented, but every example fits |

It refuses with a 400 or 404 what it does not cover: `fields`, `hl`, `channelId`, content owner parameters, writing `localizations`, and changing or deleting single items.
