# Lichess study API facts

Read on 2026-12-29. Nothing here has been saved to a real Lichess account. `sim/lichess.js` follows this file.

Labels: **[doc]** is the official [API description][api]. **[source]** is Lichess's published [server code][lila], which is not a promise and can change. **[seen]** is from a request we made without logging in. **[open]** is not settled.

## Calls

| Call | What it does | Source |
| --- | --- | --- |
| `GET /api/account` | The user's `id` and `username`. 30 calls in 5 minutes | [doc][account], limit from [source][limiters] |
| `GET /api/study/by/{user}` | One JSON object a line: `id`, `name`, `createdAt`, `updatedAt`. Strangers see only public studies. Last updated first | [doc][by], order from [source][repo] |
| `POST /api/study` | Makes a study with one empty chapter, `Chapter 1`. `name`, `visibility`, `computer`, `explorer`, `cloneable`, `shareable` and `chat` are required | [doc][create] |
| `GET /api/study/{id}.pgn` | Every chapter as text. `comments=false` leaves comments out | [doc][export] |
| `GET /api/study/{id}/{chapter}.pgn` | One chapter | [doc][export1] |
| `POST /api/study/{id}/import-pgn` | Adds one chapter for each game. Answers `{ chapters, error }` | [doc][import] |
| `DELETE /api/study/{id}/{chapter}` | 204. Deleting the last chapter leaves a new empty one | [doc][delete] |
| `DELETE /api/token` | 204. Ends the login | [doc][token] |

No documented call deletes a study.

## Limits

- One request at a time. After a 429, a minute is usually enough, but some limits take longer **[doc]** ([overview][api]). The simulator refuses any request that starts during another. Real Lichess may let some through **[open]**.
- 30 new studies a day **[doc]** ([create][create]). 64 chapters a study **[doc]** ([import][import]).
- 1,000 imported chapters a day **[source]** ([limits][limiters]).
- A "day" is 24 hours from the first use, not midnight. The limit is checked before the cost is added, so the last import may go over it **[source]** ([limiter][ratelimit]).
- One game may be 100,000 characters and 3,000 moves **[source]** ([import code][pgnimport], [chapter][chapter]). WWDB's games are at most 300 moves, so the simulator checks only the first.

## Behaviour that matters to WWDB

- **A failed import still answers 200.** `error` says why it stopped, and the games before it stay **[doc]** ([import][import]), **[source]** ([study code][studyapi]).
- Games past the 64th in one request are dropped with no error **[source]** ([splitter][multipgn]).
- An illegal move ends the game there, with no error **[source]** ([import code][pgnimport]).
- Importing into a study that doesn't exist answers 200 with no chapters. Deleting a chapter that doesn't exist answers 204 **[source]** ([controller][controller]).
- The chapter name comes from `ChapterName`, then the players, then `Event` **[source]** ([chapter maker][maker]).
- Names are normalised (NFKC), lose invisible characters, and are cut to 80 **[source]** ([chapter][chapter], [clean-up][stringops]). WWDB's names are plain ASCII and at most 50 characters.
- Lichess writes the moves again in its own notation. Its rules for naming a piece when two could move match `chess.js` when both sources are read side by side **[source]** ([writer][dumper]).
- A finished game gets a comment after its last move, such as `{ 1-0 White wins by checkmate. }` **[source]** ([import code][pgnimport]).
- A stranger asking for a private study gets 401. An owner whose study is shareable by `nobody` gets 403 **[source]** ([controller][controller]).
- A bad token gets 401 `{"error":"No such token"}`. No token gets `{"error":"Missing authorization header"}` **[seen]**.
- `updatedAt` can lag about 5 seconds behind a change, and exports carry `Last-Modified` from it. A cached read could therefore be old, so always ask with `no-store` **[source]** ([study code][studyapi]). The simulator updates it at once.

## What the simulator leaves out

- Opening names (`ECO` and `Opening` are always `?`), players in the import answer, variations, and comments inside imported games.
- The speed limit on exports, about 30 chapters a second **[source]** ([exporter][dump]). A full study takes about 2 seconds.
- The login pages. Set `sim.revoked = false` to sign in again.

## Open questions

- The docs give two defaults for `visibility`, public and unlisted. Always send it.
- The docs say `Orientation` is left out by default. The source always adds it. WWDB ignores it.
- Whether the 1,000 chapter limit will stay, because it isn't documented.
- Lichess asks apps to send a `User-Agent` that names them and says requests without one may be refused **[doc]** ([overview][api]). A web page can't set it reliably.

[api]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/lichess-api.yaml
[lila]: https://github.com/lichess-org/lila
[account]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/account/api-account.yaml
[by]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-by-username.yaml
[create]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study.yaml
[export]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-studyId.pgn.yaml
[export1]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-studyId-chapterId.pgn.yaml
[import]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-studyId-import-pgn.yaml
[delete]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/studies/api-study-studyId-chapterId.yaml
[token]: https://raw.githubusercontent.com/lichess-org/api/master/doc/specs/tags/oauth/api-token.yaml
[limiters]: https://github.com/lichess-org/lila/blob/master/modules/web/src/main/Limiters.scala
[ratelimit]: https://github.com/lichess-org/lila/blob/master/modules/memo/src/main/RateLimit.scala
[repo]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/StudyRepo.scala
[pgnimport]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/StudyPgnImport.scala
[chapter]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/Chapter.scala
[studyapi]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/StudyApi.scala
[multipgn]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/MultiPgn.scala
[maker]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/ChapterMaker.scala
[controller]: https://github.com/lichess-org/lila/blob/master/app/controllers/Study.scala
[dump]: https://github.com/lichess-org/lila/blob/master/modules/study/src/main/PgnDump.scala
[stringops]: https://github.com/lichess-org/scalalib/blob/master/lila/src/main/scala/StringOps.scala
[dumper]: https://github.com/lichess-org/scalachess/blob/master/core/src/main/scala/format/pgn/Dumper.scala
