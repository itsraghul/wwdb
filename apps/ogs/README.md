# WWDB Online Go Server connector

Stores records as encrypted games of Go in private collections of your SGF library on [online-go.com](https://online-go.com). Each record is one game on a 19x19 board, and which point each stone is played on is the data.

**This has never run against the real OGS**, only against a simulator. OGS documents its library very little, so the simulator follows what the site's own published code sends. [docs/apis/ogs.md](../../docs/apis/ogs.md) lists the facts and the open questions.

## Set up OGS (once)

1. Sign in at online-go.com and open https://online-go.com/oauth2/applications/.
2. Register an application. Choose client type **Public** and grant type **Authorization code**.
3. As redirect address, enter exactly the page the login returns to, such as `http://localhost:5175/callback.html`.
4. Copy the client ID. You don't need the client secret.

Ask OGS whether they're comfortable with the project before anyone but you uses it.

## Test

    node --test apps/ogs/test/*.test.js sim/test/ogs.test.js

## Use it in code

```js
const auth = new OgsAuth({ clientId, redirect: 'http://localhost:5175/callback.html' });
// Send the user to await auth.begin(). When they come back:
await auth.finish(location.search);
const db = new OgsBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
const { moves, url } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## How a save works

OGS can't rename a collection, so the shared protocol's last step is done differently. A save makes a private collection named `WWDB writing ...`, uploads the game to it, reads it back and compares every byte. Then it creates an empty private collection inside, which carries the record's final name. That one request is the moment the save happens. Deleting takes the inner collection away first, so a record is either whole or gone.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 160 bytes, key included | A full record is 189 moves, the length of an ordinary game. A 100-byte record is 126 |
| Saves a day | 30, counting set-up | OGS publishes no limits, and every save leaves a game in its database |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Whole database | 8 KB, encryption included | The same reason as saves a day |
| Speed | One request every 1.1 seconds | OGS's developer once gave one SGF a second. A save takes 11 to 17 seconds |

The daily counts are kept in this browser, so another browser starts its own.

## Good to know

- OGS has no narrower permission than "write", so the login could change your whole account. WWDB only uses your library.
- WWDB only changes collections at the top of your library whose names start with `WWDB writing`. The one exception is an empty collection with one of its own full names that appears there at the moment WWDB deletes the collection it was in. If the connection drops during that clean-up, the empty collection stays. WWDB ignores it, and you can delete it by hand.
- Don't put your own games in them. If one holds more than WWDB put there, WWDB won't delete it and tells you which one it is. But if you delete WWDB's game and put a single game of your own in its place, WWDB can't tell and may delete yours.
- If you change, add or remove a stone, the record is reported as damaged. Chat on a game does no harm.
- Don't share these collections. The games are encrypted, but anyone you share them with can see that they exist.
- Whether OGS keeps a deleted game somewhere is not documented. Its terms also let it keep and publish whatever is uploaded.
- The OGS token lasts 30 days, so it stays in memory and is revoked when you sign out. If you close the page without signing out, it is forgotten here but stays valid at OGS until it ends. OGS doesn't document a page for removing it.
- Someone with your OGS login could put back an older version of a record without WWDB noticing.
- Use made-up customers only.
