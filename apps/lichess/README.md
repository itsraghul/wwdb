# WWDB Lichess connector

Stores records as encrypted chess games in private Lichess studies. Each game is one chapter, and a record uses as many games as it needs, at about 150 bytes a game.

## Run

Needs Node 20 or later, `npm install` in the project folder, and a normal Lichess account. There is no app to register.

    npm run lichess

Open http://localhost:5174, sign in, and make up a passphrase. Use that exact address, not `127.0.0.1`, because Lichess sends you back to it.

    npm test

The tests use a stand-in for Lichess, not the real service.

## Use it in code

```js
const db = new LichessBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
await db.list();
await db.delete('cus_001');
```

Every connector shares these calls, listed in `docs/CONNECTORS.md`. Lichess adds `discard(title)`, which undoes an interrupted save.

## Good to know

- WWDB uses studies named `WWDB` and a number. If you rename one, WWDB can't find it.
- Lichess has no all-or-nothing save. WWDB adds the new games, reads them back, compares every move, and only then deletes the old ones.
- If a save is cut off, the record shows an error until you save again or discard the broken save. It never quietly shows the old value.
- If the cover game is deleted or damaged, WWDB offers to start again, which deletes the records. Nothing is saved while it is damaged.
- If two windows set up at the same moment, one is told to connect again. A set-up that was cut off blocks a new one for 10 minutes, unless you choose to start again.
- Limits: 4 KB a record, 4 KB a day and 64 KB in total. The daily count is kept in this browser, so another browser starts its own.
- After a "slow down" reply, WWDB waits at least a minute and tries again, twice at most.
- The Lichess token lasts about a year, so it stays in memory and is revoked when you sign out. If you close the page without signing out, an unused token stays listed at https://lichess.org/account/oauth/token, where you can remove it.
- Apps can delete chapters but not studies. After "Delete all games", remove the empty study on Lichess yourself.
- Someone with your Lichess login could delete the newest games and put back older ones without WWDB noticing.
- Use made-up customers only.
