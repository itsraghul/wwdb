# Online Go Server (OGS) SGF library facts

Read on 2026-12-29. Nothing here has been saved to a real OGS account, and nobody signed in. `sim/ogs.js` follows this file.

Labels: **[doc]** is an official OGS page. **[client]** is inferred from the site's own published source ([commit a319824][client] of the site, [commit e9ef35b][goban] of its Go library), which is not a promise and can change. **[staff]** is an OGS developer in the forum or issue tracker. **[seen]** is from one of a few read-only requests we made without logging in. **[open]** is not settled.

**The library is barely documented.** The [API description][schema] lists the addresses, but for every library call it gives no request body and says only "No response body". The bodies below come from the site's own page, [LibraryPlayer.tsx][library].

## Where a private game can live

Every player has an SGF library: collections, collections inside collections, and uploaded games. A collection is made private or open when it is created **[client]**. The top of the library, "Main Library", is not private **[client]**. There is no other place an app can put a finished game it made up. Demo boards and reviews use the realtime API and were not looked at.

## Calls

All start with `https://online-go.com/api/v1/`. Trailing slashes are written as the site sends them, which is not always how the description spells them.

| Call | What it does | Source |
| --- | --- | --- |
| `GET me/` | The user's `id` and `username` | [doc][yaml] |
| `GET library/{player}` | The whole library in one answer, see below | Address [doc][schema], shape [client][library] |
| `POST library/{player}/collections` | JSON `{ parent_id, name, private }`, with `private` 1 or 0 and `parent_id` `"0"` for the top | Address [doc][schema], body [client][library] |
| `POST me/games/sgf/{collection}` | Form upload with the SGF in `file`. The site sends type `application/x-go-sgf` and a name ending `.sgf` | Address [doc][schema], body [client][library] |
| `POST library/{player}` | JSON `{ delete_entries: [id] }` or `{ delete_collections: [id] }`. The site sends ids as text | Address [doc][schema], body [client][library] |
| `POST library/{player}` | JSON `{ game_id, collection_id, name }` links an existing game into the library | [staff][link] |
| `GET games/{game}/sgf` | The game as SGF. `without-comments=1` leaves chat out | [doc][yaml] |
| `GET games/{game}` | Game details as JSON | [doc][yaml] |
| `GET`, `POST`, `DELETE library/collections/{id}/acl` | Who a private collection is shared with | [doc][schema] |

`POST me/games/sgf/delete/` also exists **[doc]**, but its body is not documented and the site does not use it.

**There is no rename.** Neither the description nor the site can rename a collection, move a game, or change private to open. A user asked for renaming in [2017][rename] and for moving and toggling in [2024][sharing]; that issue is still open. (Puzzle collections can be renamed. They are a different thing.)

**What a library answer looks like [client]:**

- `collections`: rows of `[id, name, private, parent_id]`. `parent_id` is empty at the top.
- `games`: rows of `[entry_id, game_id, collection_id, created, started, ended, name, starred, notes, ...players, outcome, source]`. `collection_id` is empty at the top. Deleting needs the entry id, reading needs the game id.
- The site reads it as one answer with no pages.

## Behaviour that matters to WWDB

- **One upload is one request**, and holds a whole game.
- **OGS does not check an upload.** A file holding only `aaa` was accepted ([issue 2448][invalid]) and still comes back as `aaa` **[seen]**. So OGS will not catch an illegal move, and WWDB must.
- **The JSON of an uploaded game has no moves.** `gamedata.moves` is `[]` and there is no SGF in it **[seen]**, on two games. The moves only come back through `/sgf`.
- The SGF comes back as it was uploaded, including tags OGS does not use **[seen]**, on two games.
- The site's delete button for a collection only shows when it is empty **[client]**.
- The site skips a play on an occupied point, plays suicide as given and accepts repetition when it shows an uploaded game **[client]** ([GobanEngine.ts][engine]). Files without player names or with a cut-off result have broken the page ([658][names], [1788][result]), so always send `PB`, `PW` and a whole `RE`. Boards that aren't square [failed][square].
- Coordinates are two letters, column then row from the top left, `aa` to `ss` on 19x19. `B[]` and `B[tt]` are passes ([SGF 4][sgf]).

## Who can see it

- A private collection is hidden from others unless the owner shares it **[client]**, and it shows a lock to its owner.
- An open library can be read by [anyone who is signed in][visible].
- A game its owner called "technically private" answered 403 to a stranger **[seen]**. We think it sits in a private collection, but did not confirm that.
- OGS staff can read everything. WWDB's games hold encrypted bytes only.

## Login

From the [OAuth2 guide][oauth] **[doc]** unless marked:

- An app is registered by hand at https://online-go.com/oauth2/applications/, up to 5 for each user. Nothing mentions a cost.
- A **public** client uses PKCE (S256) and **no client secret**, so no server is needed.
- `https://online-go.com/oauth2/authorize/`, then `POST https://online-go.com/oauth2/token/` as a form.
- Scopes: `read`, `write`, `groups`. **None is narrower**, so `write` reaches the whole account.
- The return address must match a registered one exactly. `http://` is for local development only.
- **Both tokens last 30 days.** `POST https://online-go.com/oauth2/revoke_token/` ends one. The example authenticates with a secret. That a public client may send only `client_id` follows [RFC 7009][revoke] and is **[open]**.
- Calls send `Authorization: Bearer <token>`.
- Without a token, `me/` answers 401 with `{ "detail": "Authentication credentials were not provided." }` **[seen]**. The answer to an expired token is **[open]**.

## Browser use

- Preflights from `http://localhost:5175` allowed any origin, all methods, and the headers `accept`, `authorization`, `content-type`, `user-agent`, `x-csrftoken` and `x-requested-with`, on the API and both token addresses **[seen]**. Setting a cache header by hand is [refused][howto]; the browser's own `cache: 'no-store'` is not a header the page sets.
- Game answers carry `Access-Control-Allow-Origin: *` **[seen]**. No header exposes `Retry-After`, so a page can't read it **[seen]**.

## Limits

**OGS publishes no numbers.** What is known:

| Limit | Value | Source |
| --- | --- | --- |
| SGF downloads | 1 a second | [staff][throttle], 2021 |
| Game details | 429 at about 2 a second | A user in the [same thread][throttle], 2021 |
| Uploads | 199 files at once gave "request throttled" | A user in [2023][upload] |
| Games in a collection | A zip stopped at 200, without an error. Another user got 206 in | The [same thread][upload] |
| Registered apps | 5 for each user | [doc][oauth] |

The error bodies have the form of Django REST framework, whose 429 says "Request was throttled. Expected available in N seconds." That OGS keeps that text is **[open]**.

## Terms

The [terms of service][terms] (effective 2012) do not mention APIs, automation, storage or made-up games. They matter in three ways:

- OGS may, "at our sole discretion", delete content or freeze accounts, and is not responsible for losing any.
- Uploading grants OGS a perpetual, irrevocable licence to use and publish the content, private or not.
- Users agree not to disrupt others' use. OGS is a small free service, and every WWDB save adds a junk game to its database.

Nothing forbids this by name. **Ask OGS before anyone but Raghul uses it**, as planned for Lichess.

## Open questions, for the first real test

1. Do the library calls accept a Bearer token at all? The description lists only `Token` and cookie logins for them, while the OAuth guide says Bearer works for the API.
2. What do creating, uploading and deleting answer? WWDB ignores the answers and looks at the library instead.
3. Is a new collection or game in the library list at once?
4. What happens to the contents of a collection that is deleted while not empty? They could land in the open Main Library. WWDB always empties it first.
5. Does deleting an entry delete the game, or can its address still be opened? If so, by whom?
6. Is a game in a private collection hidden from a stranger, and from other signed-in users?
7. Do two uploads count against a daily limit? Is there one for collections?
8. The longest collection name, and whether two may share one. WWDB uses about 51 characters. Puzzle collections allow [128][schema].
9. Does the library list have a hidden maximum? A cut list would look like missing records.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code.

- Creating, uploading and deleting answer 200 with an empty body.
- Deleting a collection that isn't empty answers 200 and moves its contents to the open Main Library.
- Deleting something that isn't there answers 404 and changes nothing.
- A collection with a name already used in the same place is refused, as is a name over 128 characters.
- An entry's `name` is empty, and lists come newest first.
- Limits: one SGF a second, two other requests a second and 60 uploads an hour. Refused requests count too. `Retry-After` is left out, because a page can't see it.
- Only the forms of address the site uses exist. Unknown body fields are refused.
- A stranger gets 403 for a private game. Other people's libraries answer 404.
- Not simulated: linking games, sharing, reviews, chat and everything else. Those answer 404.

[client]: https://github.com/online-go/online-go.com/tree/a319824957fb499d3d68be15b3b2715655829e09
[goban]: https://github.com/online-go/goban/tree/e9ef35b955f94ffa8c55693a5133d931834cb99f
[library]: https://github.com/online-go/online-go.com/blob/a319824957fb499d3d68be15b3b2715655829e09/src/views/LibraryPlayer/LibraryPlayer.tsx
[engine]: https://github.com/online-go/goban/blob/e9ef35b955f94ffa8c55693a5133d931834cb99f/src/engine/GobanEngine.ts
[yaml]: https://github.com/online-go/online-go.com/blob/a319824957fb499d3d68be15b3b2715655829e09/doc/api_v1_doc.yaml
[schema]: https://online-go.com/api-docs/
[oauth]: https://docs.online-go.com/oauth2.html
[howto]: https://forums.online-go.com/t/oauth2-how-to/58804
[terms]: https://online-go.com/docs/terms-of-service
[link]: https://github.com/online-go/online-go.com/pull/3146
[invalid]: https://github.com/online-go/online-go.com/issues/2448
[names]: https://github.com/online-go/online-go.com/issues/658
[result]: https://github.com/online-go/online-go.com/issues/1788
[square]: https://github.com/online-go/online-go.com/issues/1175
[sharing]: https://github.com/online-go/online-go.com/issues/2657
[rename]: https://forums.online-go.com/t/suggestion-create-a-favorite-option-to-mark-games/13274
[visible]: https://forums.online-go.com/t/private-collection-button/34632
[throttle]: https://forums.online-go.com/t/can-we-get-an-sgf-database-dump/38837
[upload]: https://forums.online-go.com/t/is-there-a-200-games-limit-in-ogs-collections-i-can-t-seem-to-be-able-to-upload-more-than-that/49050
[sgf]: https://www.red-bean.com/sgf/go.html
[revoke]: https://www.rfc-editor.org/rfc/rfc7009#section-2.1
