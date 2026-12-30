# Add your own terrible database

Fork the repo, run `npm install`, then `npm test`. There are four things you can add. Each has a check that tells you when it works.

| You want to add | It is | Put it in | Check it with |
| --- | --- | --- | --- |
| **A format**: a new disguise, such as socks | `encode` and `decode` | `src/codecs/`, listed in `src/formats.js` | `checkFormat()` |
| **A store**: somewhere to keep disguises, such as a folder, SQLite or Redis | 4 functions | `src/stores/` | `checkStore()` |
| **A cache**: a faster copy in front of a store or platform | 3 functions | `src/caches/` | `checkCache()` |
| **A platform**: a real service, such as Trello | A class | `apps/<name>/`, with a simulator in `sim/` | `contract()` |

You don't have to send it here. All of these work from your own project, through `import ... from 'worlds-worst-database'`.

## Rules for everything

1. **Hide data in something native**, such as order, time, colour or moves. Text pasted into a text box isn't a disguise.
2. **Only encrypted bytes leave the database.** An extension never sees a readable value, a record key or the passphrase, and must not ask for them.
3. **Fail loudly.** Anything damaged, missing or out of reach throws an error. Never return a guess, an old value or an empty result instead.
4. **Zero cost.** Nothing may need a card or a billing account.
5. **Never log or save** login tokens or passphrases, and never put real people's data in a test or an issue.
6. **What people have saved must stay readable.** Never change what an existing format produces. Add a new format instead.
7. **Keep it small.** Talk to the network with `fetch`. If you need a package, say why in the pull request.

## A format

```js
export const socks = {
  encode: bytes => ...,   // a Uint8Array in, anything JSON can hold out
  decode: disguise => ..., // the same bytes back, or an error if the pieces make no sense
  maxBytes: 200,           // only if one disguise has a limit. Encryption uses 29 of them
};
await checkFormat(socks);
```

The bytes are already encrypted, so they look random. Zeros at the front are the ones that usually get lost.

## A store

A store keeps boxes. A box is `{ name, data }`: a short name and one disguise. Every function may be `async`.

```js
export function myStore() {
  return {
    list: () => [{ id, name }],  // every box, as it is right now
    read: id => ({ name, data }), // undefined if there is no such box
    write: (id, box) => {},       // adds the box, or replaces the whole of it in one step
    remove: id => {},             // fine if it is already gone
  };
}
await checkStore(myStore(), { reopen: () => myStore() });
const db = new LocalBackend({ format: socks, store: myStore() });
```

- **`write` is all or nothing.** A save counts from the moment one `write` changes a box's name, so half a box must never be visible.
- **No delay.** Once `write` or `remove` has finished, `list` must show it, in other windows too. If yours lags behind, pass `wait: ms => new Promise(r => setTimeout(r, ms))` to `LocalBackend`, which then pauses and looks again.
- **Throw when you can't answer.** An empty list means "there is no database here", and WWDB would then set up a new one. A damaged box is an error too. If you leave it out of `list`, its record looks as if it was never saved.
- Ids are letters and digits that WWDB makes up. Names contain spaces.

[src/stores/memory.js](src/stores/memory.js) is the one to copy. [src/stores/folder.js](src/stores/folder.js) shows files and errors.

## A cache

```js
const cache = {
  get: name => text,          // undefined or null if it isn't there
  set: (name, text) => {},
  delete: name => {},
};
await checkCache(cache);
const db = new LocalBackend({ format: socks, store, cache }); // or any connector built on PieceConnector
```

A plain `new Map()` works. Functions may be `async`. A cache may forget anything at any time, but must never change what it was given.

You don't need to handle expiry or freshness, because WWDB doesn't trust the cache:

- It holds records exactly as the platform does: encrypted, under a name that says which save it is.
- `get()` still asks the store or platform which save is the newest, so an old entry is never used. What it saves is the slow part, reading the pieces.
- An entry that was changed or swapped fails to open. It is dropped and the real one is read.
- If the cache throws, WWDB carries on without it. It must answer or fail, though: one that hangs holds everything up.
- `put()` checks its work on the store itself, and `list()` never uses the cache, so damage there still shows.

Leave the cache out for databases inside a RAID. It would hide the damage that `repair()` looks for. The Google Sheets connector doesn't take a cache, because it has its own save logic.

## A platform

This one takes the most work, and has extra rules.

1. **Ask first** if volunteers or a small team run it, and wait for a yes. Read its terms, and link the official page for every limit you rely on.
2. **Use an official API**, the person's own account and the narrowest permission. One request at a time, far below the limits. Never use several accounts to get more quota.
3. **Never repeat a write** unless the platform clearly refused it. `this.call()` handles that for you.
4. **Build it against a simulator** written from the documentation, and pass every test in [test/contract.js](test/contract.js).
5. **Say plainly what was tested for real** and what only ran on the simulator.
6. Touch only what WWDB made, and let people delete all of it.
7. **List its address** in `apps/wwdb/server.mjs` once real accounts are allowed. The browser blocks every address that isn't there.

[docs/CONNECTORS.md](docs/CONNECTORS.md#write-your-own) goes through it step by step.

## Sending it in

- One extension in each pull request, with its tests. For a store or a cache, that is one line in [test/extensions.test.js](test/extensions.test.js).
- `npm test` passes, and existing tests aren't loosened to get there.
- Add a line to the README's table.
- By sending it, you agree to share it under the [MIT licence](LICENSE).
