# Connectors

Every platform connector offers the same database to the app.

```js
const db = new TrelloBackend({ getToken, fetch, wait, onWait, onProgress, usage, now });
await db.connect(passphrase);        // finds the database, or creates it on first use
await db.put(key, value);            // { url, warning?, ...what was drawn }. Values must be plain JSON, and keys can't start with "raid:"
await db.get(key);                   // the value, or undefined
await db.list();                     // [{ title, key, value }] or { title, code, error } for a broken record
await db.delete(key);                // true if it existed
await db.forget(title);              // deletes a broken record by its title from list()
await db.startOver(passphrase);      // only for a database that can't be opened: deletes what is left and sets up a new one
await db.erase();                    // deletes everything; returns links the user must remove by hand, usually []
db.lock();                           // forgets the key
db.url;                              // where to look at it on the platform
```

| Option | Meaning |
| --- | --- |
| `getToken` | Returns the login token, or null once it has expired |
| `fetch` | Swapped for a simulator in tests and in practice mode |
| `wait(ms)` | Sleeps. Tests use a virtual clock |
| `onWait(ms)` | Called before waiting out a rate limit |
| `onProgress({ done, total })` | Called after each piece is written |
| `usage` | `{ get(), set(value) }`, remembers today's use. Holds only dates and counts |
| `now()` | The time in milliseconds |
| `cache` | `{ get(name), set(name, text), delete(name) }`, optional. Not for Google Sheets or Lichess, which have their own save logic. See [CONTRIBUTING.md](../CONTRIBUTING.md#a-cache) |

A new database needs a passphrase of at least 8 characters. An existing one opens with whatever it was made with.

Connecting throws an error with `startOver: true` when only `startOver()` can help, such as when the cover is gone. Ask the user before calling it.

Errors are `WwdbError` with a `code`: `input`, `passphrase`, `locked`, `auth`, `limit`, `network`, `conflict`, `damaged`, `unfinished`, `version`, `missing`, or the platform's own name for anything else.

## How Trello, Calendar and YouTube save

They extend `PieceConnector` in `src/connector.js`, which holds the whole protocol. A record is one container (a list, a calendar or a playlist) full of pieces (cards, meetings or videos). A connector only supplies `containers`, `create`, `fill`, `read`, `rename` and `remove`.

Before anything is written, the cover is read and compared with the one that was opened. If it was damaged, the save is refused, because no new browser could open the result.

1. Create a container named `WWDB writing ...` and add the pieces one request at a time.
2. Read it back and compare every byte.
3. Rename it to its final name. This single request is the moment the save happens.
4. Look again for a clash with another window, and check that the database's cover is still there. Then remove the old version.

A save that stops before step 3 changes nothing. Leftover `writing` containers are removed by a later save once they are a day old. A save that takes over 30 minutes gives up.

The final name is `WWDB <keyed hash of the record key>-<save number>-<random id>-<size>`. All of it is authenticated, so a renamed or swapped container fails to open. Only the highest save number is ever returned. Save numbers are seconds since 2026, so an old version restored next to a newer one is never returned.

**What this can't notice:** if someone with access to the account deletes or renames the newest version, WWDB doesn't know it existed. The record then looks deleted, or, if an older version was put back, that one is returned as the current value. Nobody without the passphrase can read a value or make up a new one.

## Write your own

Read the rules in [CONTRIBUTING.md](../CONTRIBUTING.md#a-platform), and start with a format and `LocalBackend`. To put it on a real platform:

1. Read the platform's rules and API limits. If volunteers run it, ask them first.
2. Extend `PieceConnector`. Set `platform`, `title`, `limits` (as a getter) and `url`, and write `authorise`, `containers`, `create`, `fill`, `read`, `rename` and `remove`. Send every request through `this.call()`, which handles retries, rate limits and ended logins. `apps/forms/src/forms-backend.js` is the shortest full one, and `test/fake-shelf.js` the smallest that works.
3. Write a simulator with `createSim()` from the platform's documentation, not from your connector, so that a misreading in one shows up as a failing test.
4. Run `contract()` from `test/contract.js` against it. It checks that nothing readable leaves the browser, that damage is always noticed, and that random trouble never gives a wrong value.

Leave `platform` and the format alone once anyone has saved something. Both are part of what is stored.

## RAID

`src/raid.js` offers `put(key, value, { mode, on })`, `get(key)`, `repair(key)` and `delete(key)` over several open connectors. It stores each piece as an ordinary record under `raid:<key>`, so it needs nothing from a connector beyond `put`, `get`, `delete` and `limits`. It saves with `put(key, value, { raid: true })`, because connectors refuse those keys otherwise. A connector with its own `put` has to pass that third argument on, and nothing else should set it. See DECISIONS.md for its rules.

## Setting up

The cover holds the salt and a check for the passphrase. Several windows may set up at the same moment, and deleting a cover that another window already used would lose its records. So a finished cover is never taken back.

1. Create an unfinished container (on Lichess, a marker game).
2. Look at the list. If anyone else's cover or recent unfinished container is there, remove your own and stop.
3. Otherwise commit the cover.

Two windows can't both see nobody, as long as the platform's list is up to date, so at most one commits. Google Sheets instead lets the oldest file win, and Google refuses a second cover tab with the same name.

## Simulators

`sim/` holds one simulator per platform, written from official documentation. Each answers the platform's real addresses through a `fetch` function, keeps its data as plain JSON, and can drop connections, return errors, or damage stored pieces the way a person would.

**Passing against a simulator proves WWDB's logic, not the platform's behaviour.** `docs/apis/` lists the documented facts each simulator follows and what the documentation leaves open.
