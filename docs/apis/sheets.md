# Google Sheets and Drive API facts

Read on 2026-12-29. Nothing here has been tried with a real Google account. `sim/sheets.js` follows this file.

Labels: **[doc]** is an official Google page or Google's machine-readable API description. **[seen]** is from a request we made with a bad login. **[open]** is not settled.

## Drive calls

| Call | Facts | Source |
| --- | --- | --- |
| `GET /drive/v3/files` | `q`, `fields`, `orderBy`, `pageSize` (1 to 1000), `pageToken`. **May return fewer files than `pageSize`**, so follow `nextPageToken` | [doc][list] |
| `POST /drive/v3/files` | Makes a file. The type `application/vnd.google-apps.spreadsheet` makes an empty spreadsheet | [doc][create] |
| `PATCH /drive/v3/files/{id}` | Changes only the fields sent. `trashed: true` moves the file to the bin | [doc][update], [bin][bin] |
| `DELETE /drive/v3/files/{id}` | Deletes for good, skipping the bin | [doc][api-drive] |

- `q` supports `appProperties has { key='…' and value='…' }` and `trashed = false`. Quotes and backslashes are escaped with a backslash **[doc]** ([terms][terms], [examples][search]).
- Without `trashed = false`, binned files are listed too **[doc]** ([list][list]). The bin is emptied after 30 days **[doc]** ([bin][bin]). The simulator never empties it.
- `appProperties` are private to the app: at most 30 a file, and 124 bytes for a key and its value **[doc]** ([properties][properties]).
- The `drive.file` permission covers only files the app made or the user opened with it **[doc]** ([permissions][scopes]).
- A file the app can't see answers 404 **[doc]** ([errors][errors]).
- **Too many Drive requests can answer 403** with the reason `userRateLimitExceeded` or `rateLimitExceeded`, or 429 **[doc]** ([limits][drive-limits], [errors][errors]). The limit is 325,000 units a minute per user, and a list costs 100, so the simulator doesn't count them.

## Sheets calls

`GET /v4/spreadsheets/{id}` takes `fields`, `ranges` (repeatable) and `includeGridData`. Cells are left out unless asked for, and a field mask overrides `includeGridData` **[doc]** ([get][get]).

`POST /v4/spreadsheets/{id}:batchUpdate` applies its requests in order. **If any is not valid, none is applied** **[doc]** ([batchUpdate][batch], [limits][limits]).

| Request | Facts, all from the [request reference][request] |
| --- | --- |
| `addSheet` | `sheetId` is optional and must not exist already. It must not be negative |
| `deleteSheet` | Needs the `sheetId` |
| `updateCells` | `fields` is required, starting from the cell. Rows may differ in length |
| `updateDimensionProperties` | `fields` is required. Sets `pixelSize` |

- 60 reads and 60 writes a minute per user, and 300 of each per project. Above that, a 429. A batch counts as one. "After 1 minute, you can execute requests again." There is no daily limit **[doc]** ([limits][limits]).
- 2 MB or less for each request is a recommendation, not a limit **[doc]** ([limits][limits]).
- A spreadsheet holds up to 20 million cells **[doc]** ([Drive help][help]).
- A colour is red, green and blue from 0 to 1, each a 32-bit float **[doc]** ([colour][colour]). Google's own sample shows `"tabColor": { "red": 0.003921569 }`, with green and blue left out **[doc]** ([field masks][masks]).
- Use `backgroundColorStyle`. `backgroundColor` is deprecated **[doc]** ([cells][cells]).
- A tab name in a range is quoted with `'` **[doc]** ([A1 notation][a1]).
- Error bodies are `{ error: { code, message, status } }`, with a status such as `INVALID_ARGUMENT` or `RESOURCE_EXHAUSTED` **[doc]** ([error model][model]). A bad login gives 401 `UNAUTHENTICATED` **[seen]**.

## Stricter than Google, on purpose

- The simulator knows only the fields and requests WWDB needs. Real ones it doesn't know also get a 400.
- Searches take `trashed`, `name`, `mimeType` and `appProperties`, joined with `and`. Ranges are whole tabs.
- Row and column sizes are checked but not kept.
- It counts any 60 seconds, not a clock minute.

## Open questions

- **The text of most error messages**, including the one for removing the last tab. Only the codes should be relied on.
- Whether the first tab arrives with `sheetId: 0` or without it. The simulator leaves it out, which is harder on the connector.
- How blank cells and rows after the last colour are returned. The simulator cuts them off and sends `{}` for gaps.
- Whether a pure black cell keeps an empty `rgbColor`. The connector reads a missing colour as black, so both work.
- Whether a colour is kept exactly as sent. Every byte survives rounding if it is.
- How soon a new file appears in a Drive search. No page promises it is at once.
- Whether Sheets answers 403 or 404 for a file the app can't see. The simulator says 404.
- Whether Google sends `Retry-After`. No page mentions it, so the simulator doesn't.

[api-drive]: https://www.googleapis.com/discovery/v1/apis/drive/v3/rest
[list]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
[create]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/create
[update]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
[bin]: https://developers.google.com/workspace/drive/api/guides/delete
[terms]: https://developers.google.com/workspace/drive/api/guides/ref-search-terms
[search]: https://developers.google.com/workspace/drive/api/guides/search-files
[properties]: https://developers.google.com/workspace/drive/api/guides/properties
[scopes]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[errors]: https://developers.google.com/workspace/drive/api/guides/handle-errors
[drive-limits]: https://developers.google.com/workspace/drive/api/guides/limits
[get]: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get
[batch]: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate
[request]: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request
[limits]: https://developers.google.com/workspace/sheets/api/limits
[help]: https://support.google.com/drive/answer/37603
[colour]: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/other#Color
[masks]: https://developers.google.com/workspace/sheets/api/guides/field-masks
[cells]: https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/cells
[a1]: https://developers.google.com/workspace/sheets/api/guides/concepts
[model]: https://cloud.google.com/apis/design/errors
