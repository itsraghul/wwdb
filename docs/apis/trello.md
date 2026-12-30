# Trello API facts

Read on 2026-12-29. Nothing here has been tried with a real Trello account. `sim/trello.js` follows this file.

Labels: **[doc]** is from an official Atlassian page. **[seen]** is from a request we made. **[staff]** and **[forum]** are from the developer community, not the documentation. **[open]** is not documented.

Base address: `https://api.trello.com/1`. Singular and plural names both work (`/member/me`, `/members/me`) **[doc]** ([introduction][intro]).

## What could break the plan

1. **A card read returns at most 1000 cards.** 1000 cards is 19 whole decks, or 530 bytes with the deck codec. A larger list needs paging, and no documented sign says the reply was cut.
2. **Archiving a list leaves its cards open.** The card limit is on open cards, 5000 per board in Trello's examples, which is 96 decks. Call `POST /lists/{id}/archiveAllCards` as well as archiving the list.
3. **Archived lists count towards a total**, 2850 per board in Trello's examples. The API reference has no call that deletes a list. One new list per save would use up a board after about 2850 saves, unless archived lists are reused or moved.
4. **Only closed boards can be deleted**, says the [support site](https://support.atlassian.com/trello/docs/deleting-a-board/). The API reference does not mention it. Close first, then delete: that is right either way.
5. **The documentation gives no order for returned cards.** Ask for `pos` and sort by it.

## Calls

Parameters go in the query string. PUT and POST may use a JSON body instead: stated for cards, and shown for boards and for the login. A 24-character hex id is a `TrelloID`. All sources are the [REST reference][rest], checked in its [OpenAPI file][spec].

| Call | Parameters | Returns | Scope |
| --- | --- | --- | --- |
| [`GET /members/{id}/boards`][members] | `filter`: `all` (default) or a comma list of `closed`, `members`, `open`, `organization`, `public`, `starred`. `fields`: default `all`. `lists`: default `none` | Array of boards | read |
| [`POST /boards/`][boards] | `name` (required, 1 to 16384 characters), `defaultLists` (default true), `defaultLabels` (default true), `prefs_permissionLevel`: `private` (default), `org`, `public`. `idOrganization`, `desc` | Body not described **[open]** | write |
| [`GET /boards/{id}`][boards] | `fields`, including `limits`. `lists`, `cards` | Board | read |
| [`PUT /boards/{id}`][boards] | `name`, `desc`, `closed`, `prefs/permissionLevel` | Board, from the introduction | write |
| [`DELETE /boards/{id}`][boards] | None | Body not described **[open]** | write |
| [`GET /boards/{id}/lists`][boards] | `filter`: `all`, `closed`, `none`, `open`. `fields`: default `all`. `cards`, `card_fields` to include cards | Array of lists | read |
| [`POST /lists`][lists] | `name`, `idBoard` (both required), `pos` | Body not described **[open]** | write |
| [`GET /lists/{id}`][lists] | `fields`: default `name,closed,idBoard,pos` | List | read |
| [`PUT /lists/{id}`][lists] | `name`, `closed`, `idBoard`, `pos` | Body not described **[open]** | write |
| [`PUT /lists/{id}/closed`][lists], [`/idBoard`][lists], [`/name`, `/pos`][lists] | `value` | Same | write |
| [`GET /lists/{id}/cards`][lists] | `fields`, `filter`, `limit`, `before`, `since`, `sort`, from [nested resources][nested] | Array of cards | read |
| [`POST /lists/{id}/archiveAllCards`][lists] | None | Body not described **[open]** | write |
| [`POST /cards`][cards] | `idList` (required), `name`, `pos` | Card | write |
| [`PUT /cards/{id}`][cards], [`DELETE /cards/{id}`][cards] | `name`, `pos`, `idList`, `closed` for PUT | Card for PUT | write |

- `id` is always returned, whatever `fields` says **[doc]** ([introduction][intro]).
- List fields: `id`, `name`, `closed`, `pos` (number), `idBoard`, `softLimit`, `subscribed`, `limits`. Card fields include `id`, `name`, `closed`, `pos` (float), `idList`, `idBoard`, `idShort`, `shortLink`, `url` ([objects][objects]).
- The scopes above are the ones for `/1/authorize`. The reference lists OAuth 2.0 scopes instead, `read:board:trello` and `write:board:trello`. Deleting a board also lists `read:organization:trello`.
- Finding the board again: `GET /members/me/boards?filter=open&fields=name`. Names are not unique, so two boards can match.
- The default list filter is contradictory: the nested page says `none`, the reference gives none. Always send `filter`.

### Card filters

From [nested resources][nested]. The default is `visible`.

| Filter | Meaning |
| --- | --- |
| `visible` | "Only returns cards in lists that are not closed" |
| `open` | "Includes cards that are open in lists that have been archived" |
| `closed`, `all`, `none` | Archived cards, everything, nothing |

So reading an archived list with the default filter should return nothing.

### Position

- `top`, `bottom` or a positive number, on lists and cards **[doc]**. It is returned as a number.
- `POST /boards/{id}/lists` defaults to `top`. No default is given for `POST /lists` or `POST /cards` **[open]**.
- Positions only mean something next to the others in the same list, and gaps are normal **[staff]** ([thread][pos]).
- What happens with equal or very close positions, and whether Trello ever renumbers cards, is **[open]**. Compare the order after reading back, not the numbers.

### Paging

- "The Trello API limits you to at most 1000 results" for cards and actions. Go further with `before` and `since`, which take a date or a card id and compare creation dates **[doc]** ([introduction][intro]). `limit` is 1 to 1000. `sort` can only be `-id`.
- Which 1000 come back, and in what order, is **[open]**. Paging on the smallest id seen is safest, not on the last card by position.
- Whether the cap covers cards nested in `GET /boards/{id}/lists?cards=open` is **[open]**. The simulator assumes it does.
- `page` is ignored for cards **[forum]** ([thread][paging]). The simulator refuses it.

## Object limits

Trello says limits vary by board and account, and that its numbers are examples. Read the real ones with `GET /boards/{id}?fields=limits` **[doc]** ([limits][limits], [nested resources][nested]).

| Limit | `disableAt` in the examples |
| --- | --- |
| Open cards per board | 5000. The [support site][addcard] also says up to 5000, slower above 1000 |
| All cards per board | 2,000,000 |
| Open cards per list | 5000 |
| All cards per list | 1,000,000 |
| Open lists per board | 475 |
| All lists per board | 2850 |
| Open boards in a free Workspace | [10][boardlimit]. Closed boards do not count |

- "Integrations should respect the disableAt limit." The API refuses at some higher number that is not given. The simulator refuses at `disableAt`.
- Going over a limit is a 403 **[doc]** ([status codes][status]). The body is **[open]**.
- "Archived lists and boards do not cascade archives to cards" **[doc]** ([objects][objects]). That cards in archived lists count as open for the limit follows from this and the `open` filter, but is not stated.
- The website can permanently delete an archived list ([support][listdelete]). The API reference has no such call.

## Rate limits

From [rate limits][rate]:

- 100 requests per 10 seconds for a token, 300 per 10 seconds for an API key. **Everyone using WWDB's key shares the 300.**
- 100 requests per 900 seconds to `/1/members/`. Nested calls such as `/1/members/me/boards` do not count, so avoid plain `/members/me`. `/1/membersSearch` and `/1/search` are also stricter.
- More than 200 refusals for a key in 10 seconds blocks that key for the rest of the window.
- Database time per token is limited too: `API_TOKEN_DB_LIMIT_EXCEEDED`. The amount is not given.

A refusal is a 429 with `{"error": "API_TOKEN_LIMIT_EXCEEDED", "message": "Rate limit exceeded"}`, or `API_KEY_LIMIT_EXCEEDED`. The name for the members limit is **[open]**.

Every reply has `x-rate-limit-api-token-interval-ms`, `-max` and `-remaining`, and the same for `api-key`. No `Retry-After` is documented, so wait out the 10 seconds.

At 100 requests per 10 seconds, one deck takes at least about 5 seconds to write.

## Errors

[Status codes][status]: 400 for missing or invalid fields, 401 for bad login or no permission, 403 for not allowed, 404 for an unknown path or object, 409, 429, 449, 500, 503, and 504 after 30 seconds.

A revoked token gives 401 with the message `invalid token` ([authorization][auth]). The reference describes errors as `{code, message}` JSON, while the 429 examples use `{error, message}`. Which errors are plain text is **[open]**, so rely on the status, not the body. The simulator's other error texts are placeholders.

## Login

From [authorization][auth]. Send the person to `https://trello.com/1/authorize` with:

| Parameter | Value |
| --- | --- |
| `key` | The API key. "It is ok for your API key to be publicly available" |
| `return_url` | Must match one of the key's allowed origins. With none set, no redirect works. `localhost` origins are allowed |
| `callback_method` | `fragment` returns the token in the address after `#`. `postMessage` is for popups |
| `scope` | `read,write`. `account` is not needed |
| `expiration` | `1hour`, `1day`, `30days`, `never` |
| `response_type` | `token` |

- `name`, the app name on the consent page, is not in that table. Trello's own [client.js][client] sends it.
- Refusing returns an empty `token=` and an `error=` in the fragment.
- No parameter to protect against forged returns, such as `state`, is documented.
- A token reaches **every board** the person can open, not only ours.

Each call can carry the login in the query string (`key`, `token`), in a PUT or POST body, or in this header:

```
Authorization: OAuth oauth_consumer_key="{key}", oauth_token="{token}"
```

Prefer the header, which keeps the token out of addresses.

**From a browser.** No page we read mentions CORS or this header in cross-origin calls. client.js is the official browser library and uses the query string. We sent two `OPTIONS` requests to `/1/members/me` with no login and origin `http://localhost:5175`. **[seen]** Both returned 204 with:

```
access-control-allow-origin: *
access-control-allow-methods: GET, PUT, POST, DELETE
access-control-allow-headers: Authorization, Accept, Content-Type
access-control-expose-headers: the six x-rate-limit headers
```

So a browser should allow the header. No request with a login has been tried. A script could not read `Retry-After` even if Trello sent it, because it is not in the exposed list.

**Ending access.** `DELETE /tokens/{token}/` ([tokens][tokens]) removes the token, which has to go in the address. People can also revoke it in their account settings.

**OAuth 2.0** arrived on 2026-09-15 ([changelog][changelog]). Trello recommends it for new apps, but says key and token login has no end date **[staff]** ([announcement][oauth2]).

## Cost

An API key belongs to an app made at `https://trello.com/apps/admin`, owned by a Workspace. The first visit asks the owner to accept a Joint Development Agreement ([managing apps][apps]). The app need not be a Power-Up. No page we read mentions a payment or a card, but none promises that it is free either **[open]**. The [Free plan][pricing] lists unlimited cards and 10 boards per Workspace.

## What the simulator assumes

- Equal positions are ordered by id. `bottom` is the default for cards, and `top` for lists.
- Unknown parameters and field names give 400, so typing mistakes show up. Real Trello may ignore them.
- Documented options WWDB does not need, such as `idBoardSource` or `actions`, also give 400.
- Returned bodies marked open above use the same shape as the matching GET. Deletes return `{"_value": null}`.
- A request header outside the list above fails as it would in a browser.

[intro]: https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/
[rest]: https://developer.atlassian.com/cloud/trello/rest/
[spec]: https://developer.atlassian.com/cloud/trello/swagger.v3.json
[members]: https://developer.atlassian.com/cloud/trello/rest/api-group-members/
[boards]: https://developer.atlassian.com/cloud/trello/rest/api-group-boards/
[lists]: https://developer.atlassian.com/cloud/trello/rest/api-group-lists/
[cards]: https://developer.atlassian.com/cloud/trello/rest/api-group-cards/
[tokens]: https://developer.atlassian.com/cloud/trello/rest/api-group-tokens/
[nested]: https://developer.atlassian.com/cloud/trello/guides/rest-api/nested-resources/
[objects]: https://developer.atlassian.com/cloud/trello/guides/rest-api/object-definitions/
[limits]: https://developer.atlassian.com/cloud/trello/guides/rest-api/limits/
[rate]: https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/
[status]: https://developer.atlassian.com/cloud/trello/guides/rest-api/status-codes/
[auth]: https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/
[client]: https://developer.atlassian.com/cloud/trello/guides/client-js/getting-started-with-client-js/
[apps]: https://developer.atlassian.com/cloud/trello/guides/power-ups/managing-apps/
[changelog]: https://developer.atlassian.com/cloud/trello/changelog/
[addcard]: https://support.atlassian.com/trello/docs/adding-cards/
[boardlimit]: https://support.atlassian.com/trello/docs/why-cant-i-create-a-board/
[listdelete]: https://support.atlassian.com/trello/docs/archiving-lists-deleting-lists/
[pricing]: https://trello.com/pricing
[pos]: https://community.developer.atlassian.com/t/how-to-know-the-position-of-a-card-checklist-list/35844
[paging]: https://community.developer.atlassian.com/t/how-to-achieve-pagination-in-trello/70803
[oauth2]: https://community.developer.atlassian.com/t/oauth-2-0-3lo-is-now-available-for-trello/102691
