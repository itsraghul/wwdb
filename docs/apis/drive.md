# Google Drive API, for folders and their dates

Facts behind `sim/drive.js`, read on 2027-01-02 from official Google pages only, except where a line says otherwise. **Nothing here was tried with a real account**, and no request was sent to the API. "Not documented" means we looked and Google does not say.

The machine-readable description is the strictest source: [Drive v3][api] (revision 20261215). The facts about cost and about spam come from [forms.md](forms.md), read on 2026-12-29. That page also covers the part of Drive that Google Forms needs.

## One permission is enough

`https://www.googleapis.com/auth/drive.file` is accepted by every call below ([API][api]). It is the one the Sheets and Forms connectors already use, and Google calls it [non-sensitive][scopes].

- It covers files the app made, and files the user [opened or shared with the app][scopes]. The page doesn't mention folders or what is in them.
- So WWDB **can't see a file that the user puts in one of its folders**. Nothing in the API says that a folder holds more than the app is shown: there is no count, and a folder has [no size][api].
- Folders, forms and spreadsheets made by WWDB are all visible to all three connectors. They must tell each other's files apart by type.

## Calls

| Call | Facts |
| --- | --- |
| [`POST www.googleapis.com/drive/v3/files`][create] | Makes a folder, if `mimeType` is [`application/vnd.google-apps.folder`][folder]. `parents` says where, and may hold [only one folder][folder]. Without it, the folder goes to My Drive |
| [`GET /drive/v3/files`][list] | Finds folders, and what is in one |
| [`GET /drive/v3/files/{id}`][api] | One file |
| [`PATCH /drive/v3/files/{id}`][update] | Changes only the fields sent. `name` renames, `trashed: true` moves to the bin |
| [`DELETE /drive/v3/files/{id}`][api] | Deletes for good, skipping the bin. WWDB never uses it |

The discovery document names a batch address. It is not used, because one request at a time is the rule here.

## The two dates

| | `createdTime` | `modifiedTime` |
| --- | --- | --- |
| Can be set on a new file | Yes, as far as the docs say. [Read-only fields are marked "Output only"][api], and this one isn't | The same |
| Can be set later | **Not documented.** rclone, a program that copies files to Drive, [says it can't][rclone] | Yes: "[`files.update` with `{'modifiedTime':'timestamp'}`][v3]" |
| Form | RFC 3339 | RFC 3339 |
| Precision | Not documented. rclone [says 1 millisecond][rclone-time] | The same |

- "**The modified date is set automatically if not provided** in the resource body" of an update ([v2 to v3][v3]). So renaming a small folder, even to the same name, loses the date it had. So does putting that folder itself in the bin and taking it out again.
- `trashed` is true "either explicitly or [from a trashed parent folder][api]". So binning the folder around the small ones sends no change to the small ones.
- Setting `modifiedTime` also sets `modifiedByMeTime`, which WWDB doesn't use.

Not documented:

- whether a folder's `modifiedTime` changes when something is added to it. An old [forum thread about rclone][rclone-forum] says it doesn't
- whether a date in the future, before the account existed, or a modified date before the created one is refused
- whether dates work the same for folders as for files with content.

So WWDB sets both dates when it makes the small folder and never changes them. It uses whole seconds, created dates from 2008 to July 2016 and modified dates from 2017 to July 2025. It reads everything back before a save counts.

## Finding folders

- `q` supports `mimeType = '…'`, `trashed = false`, `name contains '…'` and `'<id>' in parents`, joined with `and`, `or`, `not` and brackets ([search][search], [terms][terms]).
- For a name, `contains` "[only performs prefix matching][terms]". Every name that WWDB gives to a record starts with `WWDB`, before and after the rename, so this search leaves the small folders out.
- `in parents` checks [only direct parents][terms].
- Without `orderBy` the order is [arbitrary][search].
- **Binned files are listed** unless `trashed = false` ([list][list]).
- `pageSize` is 1 to 1000. **A page may hold fewer.** Only a missing `nextPageToken` means the end. "If new items are added or removed, your [expected results might differ][api]" while paging. `incompleteSearch: true` means results may be missing.

What that means for the connector: if something is removed between two pages, the rest may move up and one is skipped. The removed one was in that list, and is not in the next. So a list of several pages counts only once the next one has everything it had.

## The bin

- Files in the bin are [deleted after 30 days][bin], and can be restored until then. Only the owner can bin a file.
- Deleting a folder for good deletes "[all descendants owned by the user][bin]".

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Use | 325,000 units a minute per user. A list costs 100, a change or a new file 50, a read 5 | [Drive limits][limits] |
| Requests a day | No limit | the same |
| Things in one folder | 500,000 | [Folders][folder] |
| Things one account may have made | 500 million | the same |
| Folders inside folders | 100 levels | the same |

Not documented: the longest search, and how fast an app may make folders for a long time.

## Errors

- The body is `{ error: { code, message, errors: [{ domain, reason, message }] } }` ([errors][errors]).
- Too fast: 403 `userRateLimitExceeded`, 403 `rateLimitExceeded` or 429 `rateLimitExceeded`. Google says to back off, and does not mention `Retry-After`.
- 403 `dailyLimitExceeded`: the project has a cap and reached it. 403 `storageQuotaExceeded`: the user's storage is full.
- 404 `notFound` for a file the app can't see or that is gone. 401 `authError` for an ended login.

## Cost and terms

- Drive's Standard Tier [needs no billing account or card][tiers]. Going over a limit gives an error, not a bill.
- The [Workspace user data policy][policy] says Drive scopes are not allowed for "**backup of user or app content** from a developer's app or project to Drive", or for "circumvention of Drive storage limits". WWDB is not a backup, but storing an app's records in Drive is close to it, as it is for the Sheets and Forms connectors. Empty folders [have no size][api], and a few hundred bytes of records get round no storage limit in practice, but hiding data in their dates looks more like it than a quiz does.
- Google's [abuse policy][abuse] names content "created by an automated program" and "nonsensical content" as spam. The rule is about spamming people, and these folders are private.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code. Where Google is silent, it picks what is hardest on a connector.

- `createdTime` in an update is refused with a 403 `fieldNotWritable`.
- Dates in the future, and a modified date before the created one, are refused.
- Adding something to a folder changes that folder's modified date.
- Searching in a folder that is gone is a 404, even if it is one of several in the search.
- `parents` is left out when the app can't see the parent.
- Lists come in the order of the random ids. The first page holds at most half the files. When more files exist than fit in one page, the second is empty. A page token works only with the request it came from.
- `and` and `or` can't be mixed without brackets.
- A folder made inside a binned folder is in the bin.
- A missing permission is 403 `insufficientPermissions`.
- Drive's too-fast errors aren't counted, because WWDB can't reach that limit. Tests inject them.
- Of Drive's addresses, it claims only searches for folders or inside one, the folders it holds, and the plain address that makes a file. So it can run beside the Forms and Sheets simulators, if it is asked before Sheets.
- Unknown fields and parameters are refused, and so are real ones it does not cover, such as `orderBy`, `addParents`, colours and every other type of file.

## Open questions for the first real run

1. Does Drive accept both dates on a new **folder**, and give them back exactly? If not, the first save fails with "did not return the same pieces" and nothing is saved.
2. Is a created date from before the account, or from before Drive existed, accepted?
3. Does anything change a small folder's modified date by itself, such as opening it, sharing the folder around it, or Drive for desktop syncing it?
4. How soon does a new folder appear in a search? The connector waits and looks again for a while, and then gives up without saving.
5. Does `name contains 'WWDB'` find every one of them, straight after it is made?
6. Is searching in a folder that is gone a 404 or an empty list? Both are handled.
7. Does Google slow down an account that makes 50 folders in half a minute?

[api]: https://www.googleapis.com/discovery/v1/apis/drive/v3/rest
[create]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
[list]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
[update]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
[folder]: https://developers.google.com/workspace/drive/api/guides/folder
[v3]: https://developers.google.com/workspace/drive/api/guides/v2-to-v3-reference
[search]: https://developers.google.com/workspace/drive/api/guides/search-files
[terms]: https://developers.google.com/workspace/drive/api/guides/ref-search-terms
[bin]: https://developers.google.com/workspace/drive/api/guides/delete
[limits]: https://developers.google.com/workspace/drive/api/guides/limits
[errors]: https://developers.google.com/workspace/drive/api/guides/handle-errors
[scopes]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[tiers]: https://developers.google.com/workspace/guides/quota-usage-tiers
[policy]: https://developers.google.com/workspace/workspace-api-user-data-developer-policy
[abuse]: https://support.google.com/docs/answer/148505
[rclone]: https://github.com/rclone/rclone/blob/master/backend/drive/metadata.go
[rclone-time]: https://rclone.org/drive/#modification-times-and-hashes
[rclone-forum]: https://forum.rclone.org/t/google-drive-update-folder-mtime-when-files-within-the-folder-change/5357
