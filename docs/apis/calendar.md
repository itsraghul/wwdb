# Google Calendar API v3

Facts behind `sim/calendar.js`, read on 2026-12-29 from official Google pages only. **Nothing here was tried with a real account**, except that Google's public cross-origin check was asked without a token. "Not documented" means we looked and Google does not say.

Base address: `https://www.googleapis.com/calendar/v3/`. The [machine-readable description](https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest) (revision 20261216) was compared with the pages below, and the scopes agree.

## Can we find our own calendars with `calendar.app.created` alone?

**No.** [calendarList.list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list) is the only call that lists calendars, and it accepts only `calendar`, `calendar.readonly`, `calendar.calendarlist` and `calendar.calendarlist.readonly`. With `calendar.app.created`, `calendarList.get` and `calendars.get` work, but both need an id we already know.

So WWDB needs two scopes, each starting `https://www.googleapis.com/auth/`:

| Scope | [Google's description](https://developers.google.com/workspace/calendar/api/auth) | Used for |
| --- | --- | --- |
| `calendar.app.created` | Make secondary Google calendars, and see, create, change, and delete events on them | Everything except finding |
| `calendar.calendarlist.readonly` | See the list of Google calendars you're subscribed to | Finding our calendars |

- The second scope also shows WWDB the names of the user's other calendars. It does not open their events.
- **Sensitive or not: not documented for these two.** Google says the [Data Access page](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) of the Cloud project shows it, and gives "reading events stored in Google Calendar" as an example of a sensitive scope. Look there before relying on either answer.
- If either is sensitive and the app is unverified, users see a warning and the project is capped at [100 new users in total](https://support.google.com/cloud/answer/7454865). In [Testing status](https://support.google.com/cloud/answer/15549945), up to 100 listed test users can sign in and consent expires after 7 days, whichever scopes are used.
- Users can [untick single scopes](https://developers.google.com/identity/oauth2/web/guides/use-token-model) when they consent, so check that both were granted.
- That `calendar.app.created` reaches only calendars made by this app is what its name suggests. Google's text does not say it outright, nor what error other calendars give.

## Calls

Scopes are shortened: `calendar` is `https://www.googleapis.com/auth/calendar`, and `.x` is that address followed by `.x`.

| Call | Request | Scopes, any one of |
| --- | --- | --- |
| [calendars.insert](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert) | `POST calendars`, `summary` required | `calendar`, `.app.created`, `.calendars` |
| [calendars.patch](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/patch) | `PATCH calendars/{calendarId}` | the same |
| [calendars.delete](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/delete) | `DELETE calendars/{calendarId}`, no body, empty answer | the same |
| [calendarList.list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list) | `GET users/me/calendarList` | `calendar`, `.readonly`, `.calendarlist`, `.calendarlist.readonly` |
| [events.insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) | `POST calendars/{calendarId}/events`, `start` and `end` required | `calendar`, `.app.created`, `.events`, `.events.owned` |
| [events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) | `GET calendars/{calendarId}/events` | the same, plus `.readonly` and five read-only event scopes |

**Calendars.** Writable: `summary`, `description`, `location`, `timeZone`. [Answers](https://developers.google.com/workspace/calendar/api/v3/reference/calendars) add `id`, `etag`, `kind` and `dataOwner`. A new calendar is [added to the user's list](https://developers.google.com/workspace/calendar/api/concepts/events-calendars) and cannot be taken off it while they own it. Deleting only works on secondary calendars.

**calendarList.list.** Parameters: `maxResults` (default 100, never more than 250), `pageToken`, `showHidden`, `showDeleted`, `minAccessRole`, `syncToken`. Entries have `id`, `summary`, `summaryOverride` (the user's own name for it), `accessRole`, `primary` and `hidden`. **Hidden calendars are left out unless `showHidden=true`.**

**events.insert.** Give `start.dateTime` and `end.dateTime`. Useful options: `summary`, `transparency`, `reminders`, `id`. Query option `sendUpdates`: `all`, `externalOnly` (default) or `none`.

**events.list.** Parameters used: `maxResults`, `pageToken`, `orderBy`, `singleEvents`, `timeZone`, `timeMin`, `timeMax`. Answers have `items`, `timeZone`, and either `nextPageToken` or `nextSyncToken`.

**Any call** accepts [`fields`](https://developers.google.com/workspace/calendar/api/guides/performance), such as `nextPageToken,items(id,start)`. Leaving out `nextPageToken` hides that there is more.

## Times

- `dateTime` is RFC 3339 text. The [reference](https://developers.google.com/workspace/calendar/api/v3/reference/events) requires an offset unless `timeZone` is given. The [concepts page](https://developers.google.com/workspace/calendar/api/concepts/events-calendars) contradicts it, saying the calendar's zone is used. Always send `Z`.
- Answers from get and list are in the zone given by the `timeZone` parameter, or else [the calendar's zone](https://developers.google.com/workspace/calendar/api/concepts/events-calendars). So a time sent in UTC can come back as `2030-01-01T16:15:00-05:00`. **Compare instants, never text.**
- Not documented: whether UTC is written `Z` or `+00:00`, whether milliseconds are kept, the zone of a new calendar made without `timeZone`, and the zone used in the answer to an insert.

## Order and pages

- Without `orderBy` the order is "unspecified, stable". `orderBy=startTime` needs `singleEvents=true`. `orderBy=updated` also exists.
- `maxResults` defaults to 250 and is never more than 2,500. **A page may hold fewer, or none at all, while more follow.** Only a missing `nextPageToken` means the end.
- The next page needs the [exact same request](https://developers.google.com/workspace/calendar/api/guides/pagination) plus `pageToken`.
- Not documented: whether a `maxResults` above the maximum is cut or refused, and whether a new event is visible to list at once.

## Event ids

We may choose [`id`](https://developers.google.com/workspace/calendar/api/v3/reference/events): 5 to 1,024 characters from `a` to `v` and `0` to `9`, unique within the calendar. A repeat gives 409 `duplicate`, but Google does not guarantee that a clash is noticed. This makes a lost reply mostly safe to check. Calendar ids cannot be chosen, so a lost reply to calendars.insert may leave an unknown calendar behind.

## No alerts, invitations or busy time

- `reminders: { useDefault: false }` with no `overrides` means [no reminders](https://developers.google.com/workspace/calendar/api/v3/reference/events). Send it on every event, since the user can set defaults for any calendar.
- Without `attendees` there is nobody to invite. `sendUpdates=none` makes sure.
- `transparency: "transparent"` marks the time as available.
- Users can choose to be told about new events or get a daily agenda, [per calendar](https://developers.google.com/workspace/calendar/api/concepts/reminders). That is their setting, and an event cannot opt out.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Requests per user | 600 a minute, sliding window | [Quotas](https://developers.google.com/workspace/calendar/api/guides/quota) |
| Requests per project | 10,000 a minute | the same |
| A patch | Counts as 3 | [calendars.patch](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/patch) |
| **New calendars** | **Not more than 60 "in a short period"**, back in "possibly several hours" | [Use limits](https://knowledge.workspace.google.com/admin/calendar/avoid-calendar-use-limits) |
| New events | 100,000 "during a short period", back in "possibly several months" | the same |
| Fast writes to one calendar | May be refused at any time, no number given | [Quotas](https://developers.google.com/workspace/calendar/api/guides/quota) |

The two creation limits are written for **paid Workspace accounts**. Google says trial, education, nonprofit and similar accounts have stricter ones it does not publish. The page gives no numbers for ordinary Gmail accounts.

Not documented: how long a "short period" is, whether deleting a calendar gives its place back, how many calendars one account may hold, the longest calendar name, and how far ahead an event may be.

## Errors

Shape: `{ "error": { "code", "message", "errors": [{ "domain", "reason", "message" }] } }`, from the [error guide](https://developers.google.com/workspace/calendar/api/guides/errors).

| Status | Reason | Meaning |
| --- | --- | --- |
| 400 | `timeRangeEmpty` and others | Wrong request, don't retry |
| 401 | `authError` | Token expired or invalid |
| 403 or 429 | `rateLimitExceeded` | Too fast. Google says to treat both the same and back off |
| 403 | `userRateLimitExceeded` | Too fast, back off |
| 403 | `quotaExceeded` | A use limit, such as 60 calendars. Waiting may take hours |
| 404 | `notFound` | Missing, or not ours to see |
| 409 | `duplicate` | That event id exists |
| 410 | `deleted` | Already deleted event |
| 500 | `backendError` | Back off |

**A 403 has three meanings, so read `reason`.** The error for a missing scope is not in the guide. No `Retry-After` header is mentioned.

## Cost and browser use

- The [Standard Tier](https://developers.google.com/workspace/guides/quota-usage-tiers) is the default, free, and needs no billing account or card. Going over the quota slows requests and never creates a charge. Charges starting 2027-04-01 apply only to projects that join the Scaled Tier.
- From 2027-02-01, "external AI agents or similar access tools" must use Google's MCP servers or `gwscli`, says the same guide. WWDB is not an AI agent, so this does not appear to apply.
- Google APIs [support CORS](https://developers.google.com/identity/oauth2/web/guides/use-token-model), so a web page can call them with a token. Checked on 2026-12-29: the preflight for `http://localhost:5175` allowed GET, POST, PATCH and DELETE with `authorization` and `content-type`.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code, or noted here.

- Creation limits use windows of 6 hours for calendars and 90 days for events. Deleted calendars still count. These counts restart when saved state is reloaded.
- Too-fast errors rotate through the three documented forms.
- Other people's calendars and the user's own give 404. A missing scope gives 403 `insufficientPermissions`.
- A new calendar without `timeZone` takes the user's zone, New York. UTC is written `Z`, without milliseconds.
- The first page of events holds at most half of them. When there are more events than one page can hold, the second page is empty.
- Unknown parameters and body fields are refused, as are real ones it does not cover, such as `syncToken` and `q`. Real Google may ignore some.
- An event that ends when it starts is refused.
- Not simulated: the project quota, limits on fast writes to one calendar, delays before a write is visible, and every other method. Those answer 404.
- `state.alerts` lists every event that would have set off a reminder or an invitation. It should stay empty.
- `sim.fail(403)` answers `userRateLimitExceeded`.
