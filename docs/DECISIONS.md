# Decisions

| Decision | Why |
| --- | --- |
| Data must hide in something native, never in a text box | It's the whole joke. This moved Notion, GitHub issues and Drive filenames to "later" |
| Lichess, not Chess.com | Chess.com's public API can't write |
| Lichess private studies, not game import | Imports are public and have no documented API delete |
| Google Sheets first | Non-sensitive permission, atomic saves and a visible result |
| Encrypt in the browser | Platforms and WWDB never see readable data |
| No server in v1 | No tokens to protect and nothing to pay for |
| One Sheets tab per record, no manifest | Saves are atomic, and the list of tabs is the index |
| Users' own accounts, never several accounts for more quota | Respects platform terms |

## Where the Sheets connector differs from the spec

The spec describes a general design with chunks, a manifest, a root and generation numbers. The connector is simpler:

- Each record is one tab, up to 4 KB. There is no chunking, manifest or root.
- Tab names are a keyed hash of the record key, so they reveal nothing.
- A cover tab holds the salt and a passphrase check.
- Clashes are caught because deleting a missing tab or adding a duplicate name makes Google reject the whole batch.
- An older version of a record restored by someone with edit access isn't detected.
- If two windows set up at once, the oldest spreadsheet wins and the empty spare goes to the Drive bin. Two spreadsheets that both hold records are never guessed between: WWDB links to both and asks.
- Deleting everything moves the whole spreadsheet to the Drive bin, including any tabs the user added.

## Where the Lichess connector differs from the spec

- There is no manifest or root. Each chapter name holds a keyed hash of the record key, a save number, a random ID and the part number, and the chapter list is the index.
- A record is encrypted once and then split into games, instead of being encrypted chunk by chunk.
- Lichess can't save atomically. A save adds games, reads them back, compares every move, then deletes the old ones.
- Save numbers are seconds since 2026.
- Only the highest save number may be returned. If its games are incomplete, reading fails, because falling back could return an old value as if it were current.
- Two windows saving the same record at once are caught by the read-back. Whichever sees the clash takes its games back, which can be both.
- Setting up adds a one-move marker game first. See "Setting up a database" below.
- Apps can't delete a study, only its chapters, so leaving means removing the empty study by hand.
- The daily cap is counted per browser, because there is no WWDB server to count it.

## What WWDB can't notice

- Someone who can edit the account or folder can delete a record, or replace its newest version with an older one. The list of containers is the only index, so nothing says that a newer version existed. This is true of every platform and of `LocalBackend`.
- Noticing it would need a second record of the last save number, for example in the browser, and would only help in that browser. It isn't built.
- A record's size and the time it was saved are visible to the platform.

## What the browser may load and contact

- Each page of `npm start` and `npm run sheets` comes with rules for the browser, from `scripts/page-rules.mjs`: only the page's own code runs, and only listed addresses can be contacted. The point is to keep a token or passphrase from being sent elsewhere if hostile code ever got into the page.
- The addresses for real accounts are in each app's `server.mjs`. YouTube, Visualizer and Habitica are left out while real accounts are off for them, so the browser refuses them too.
- Google's setup page doesn't list the address its library uses to end a login, `oauth2.googleapis.com/revoke`. It was found by reading the library on 30 December 2026. Without it, signing out would leave the token valid.
- The browser console shows one blocked style from Google's library. It belongs to a button WWDB doesn't use.
- The public site builds its rules with the same code. It has no logins, so it may contact only itself.
- `npm run lichess` has its own small server without these rules. Use `npm start` for a real Lichess login.

## Building against simulators first

On 29 December 2026 Raghul asked for the whole product before any manual testing. Each simulator was written from official documentation, separately from its connector, so that a misreading by one shows up as a failing test. A simulator can't reveal where a real platform differs from its documentation. The open questions are listed in `docs/apis/`.

## How Trello, Calendar and YouTube save

- One container per record: a list, a calendar or a playlist. It is filled under a temporary name, checked, then renamed. The rename is one request, so a save either happens or doesn't.
- There is no manifest or root. The container's name holds a keyed hash, a save number, a random ID and the size, and the platform's own list is the index.
- Records are smaller than the spec's 4 KB, because every byte or deck costs requests: 193 bytes on Trello, 128 on Calendar and 100 on YouTube.
- Trello can't delete a list, so a deleted record stays in Trello's archive, encrypted, until the whole database is erased.
- Calendar needs a second permission that shows the names of the user's other calendars. Without it, a fresh browser can't find WWDB's own calendars.

## Setting up a database

The long random tests found two ways that windows setting up at the same moment could lose a saved record, both because a window deleted its cover after another had used it. The rule now:

- A finished cover is never taken back. A window announces itself with an unfinished container, looks, and stops if it sees anyone else.
- If a database can't be opened any more, WWDB says why and offers to start again. It never deletes anything without asking, and it looks again just before deleting.
- Every operation checks that the database is still the one that was opened. A window left open after someone else erased it stops with an error.
- Nothing is saved while the cover is damaged. A window that is already open could still save, but no new browser could read the result. Reading still works there, so records can be copied out. This costs one extra read a save.

Known gaps, all rare:

- A meeting the user adds to a WWDB calendar in the moment between the check and the delete is lost with it.
- YouTube's list of playlists comes in pages. One playlist deleted and another added between two pages can hide a third, so a record can seem missing until the next look.
- Empty spare boards or files from a set-up that was cut off are left alone, because deleting them could hit another window's work.

## Online-Go, Google Forms and Visualizer

- They use the same save logic as Trello, Calendar and YouTube.
- Online-Go can't rename a collection. A save counts once an empty collection with the final name is created inside the record's own, which is also one request.
- A Go game never uses the same point twice, so ko never comes up. Captures are still worked out, because they decide which moves are legal.
- Google Forms uses one question per byte. Fitting two bytes in a question was possible, but this is simpler and stays well inside Google's limits.
- A form list of several pages is read again until it comes back the same twice. Otherwise a form deleted by another window could hide a saved record.
- A free Visualizer account stops listing shots a month after upload. So shots older than two weeks are uploaded again when the database is opened. If nobody opens it for a month, a new browser finds nothing.

## Google Slides, Google Drive, Todoist, Habitica and GitHub

Each connector's README and its page in `docs/apis/` have the details. The choices that affect the rest of WWDB:

- **Slides:** the order comes from where a shape sits, not from its id, because Google may change ids when somebody edits the deck.
- **Drive:** the data is in two dates of each empty folder. All of them are in the past, and each also holds the folder's position. WWDB can't see files that a user adds to its folders, so those go to the bin with the folder, for 30 days.
- **Drive in the simulators:** Sheets and Drive both make files at the same address, so a simulator's `matches()` also gets the request.
- **Todoist:** one project holds everything and a record is a section, because a free account has only five projects. That leaves room for 690 bytes.
- **Habitica:** it deletes one reward at a time, at 30 requests a minute. So a record is renamed to an unfinished save first, which removes it in one request, and a later save finishes a deletion that was cut off.
- **GitHub:** it renames branches in the background. So a save counts once a second branch with the final name is made on the same commit, and the first is then deleted.
- **Pasted tokens:** Todoist and GitHub have no login for a page without a server, so the user pastes a token. It is kept in memory only, its field is emptied at once, and WWDB says that only the user can end it. The GitHub token is limited to one private repository. Todoist has nothing narrower than the whole account.
- **Habitica is off for real accounts** in the app and stays out of the package, because a small team runs it and nobody has asked them.

## RAID

`src/raid.js` puts one record on several platforms, on top of the connectors. No connector or format changed.

- **Mirror** puts the whole record on two or more platforms. **Parity** puts half on one, half on another and their XOR on a third, so any two rebuild it.
- A save only succeeds once every platform holds its new piece. So any piece that can be read is from the last finished save, or from a newer one that was cut off. An old value can't pass for the current one.
- That is why saving and deleting are refused while a platform that holds the record is away. Reading still works, which is the point.
- Platforms without a good piece are written first. Without that rule, two cut-off saves in a row could spoil two of the three parity pieces.
- Each piece names its platforms by one letter, set in `apps/wwdb/platforms.js`. Those letters are part of the saved format.
- Known gap: if a record is saved again on entirely different platforms while the first ones aren't connected, WWDB can't know about the old pieces. Connect all of them and the newest save wins.

## What the spec asked for and WWDB leaves out

- **"Stay connected".** It would mean saving login tokens, which the project rules forbid.
- **Votes from everyone** for the humiliation score. There is no server to count them, so the score is only your own.

## YouTube never repeats a video

Google's documentation contradicts itself on whether a playlist can hold the same video twice. `src/codecs/setlist.js` picks each video from those not used yet, so the question doesn't matter. One playlist holds up to 209 encrypted bytes, which is more than a day's quota allows anyway.

## The SDK

- Other projects install `worlds-worst-database` from npm. The package leaves out the site, the app and the tests. Raghul publishes it by hand, because it needs their npm account. A published version can never be changed, so every release needs a new version number.
- `LocalBackend` exists so that a new disguise needs only `encode` and `decode`. It is an ordinary `PieceConnector`, so it has the same encryption, damage checks and save order as the platforms.
- A store is four functions on whole boxes, so a file, a table row or a Redis key fits. Changing a box's name is one `write`, which is what makes a save all or nothing.
- An error from a store is reported as trouble with the store, never as a damaged record. Otherwise someone could be told to start again while their data is fine.
- A cache sits below the encryption and is keyed by the full container name, which is different for every save. The platform's list is still read each time. That costs one request, and means no expiry rules and no stale values.
- `list()` skips the cache, so damage on the platform still shows somewhere. A `get()` answered by the cache returns the right value even if the platform's copy was damaged.
- A value that would come back different is refused, so `put()` never reports success for something it lost.
- A new database needs a passphrase of 8 characters, checked in the connectors and not only in the app. Older databases with a shorter one still open.
- Only RAID may save keys that start with `raid:`. Otherwise a program that lets strangers choose keys would let them replace RAID records.
- `src/formats.js` gives all thirteen formats one shape. The files in `src/codecs/` stay as they are, because saved data depends on them.
- The package has the Trello, Sheets, Calendar, Forms, Slides, Drive, Todoist and GitHub connectors only. Lichess, Online-Go, Visualizer and Habitica haven't been asked, and YouTube is paused. Their formats are included, because a format contacts nobody.

## Plain JavaScript, not TypeScript or Angular

The spec planned both. The code has no build step and one dependency, which keeps it easy to run and host for free. Moving later is possible, because the shared code has no framework in it.
