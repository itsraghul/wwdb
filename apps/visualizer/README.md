# WWDB Visualizer connector

Stores records as encrypted espresso shots on [Visualizer](https://visualizer.coffee). Each record is one shot, and the data is in its pressure and flow curves: every quarter of a second holds two bytes.

> **Don't use this on the real Visualizer yet.** It looks like a one-person service, and its owner hasn't been asked. Nothing may be saved there until they agree. This connector has only ever run against a simulator written from Visualizer's documentation and source code.

## Before real use

1. Ask the owner, and wait for a yes. The contacts are in [docs/apis/visualizer.md](../../docs/apis/visualizer.md).
2. Decide whether the one-month limit below is acceptable. It can't be avoided at no cost.
3. Decide how people sign in. A login button needs Visualizer Premium, so WWDB asks for a personal token. Visualizer's documentation says to use a login app for anything you distribute, so ask the owner about this too.

## If the owner agrees

1. Keep your Visualizer profile **private**, which is the default. WWDB refuses to save while it's public.
2. In your Visualizer profile settings, create a personal access token with the **read** and **write** permissions. A free account gets one active token.
3. Paste it into WWDB. It stays in memory only, so reloading the page means pasting it again. When you finish, revoke it in the same place.

## Test

    node --test apps/visualizer/test/visualizer.test.js sim/test/visualizer.test.js

## Use it in code

```js
const db = new VisualizerBackend({ getToken: () => token, usage });
await db.connect(passphrase);
const { shot } = await db.put('cus_001', { name: 'Asha', plan: 'pro' }); // { elapsed, pressure, flow }
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 200 bytes, key included | That is a shot of 29 seconds, like a real one |
| New shots a day | 4, counting set-up and renewals | A free account gets 10 in any 24 hours, your own included. Two of WWDB's days can touch, which makes 8 |
| Records | 12 | On a free account each one must be uploaded again within the month |
| Requests | 10 a minute, 50 in ten minutes | Visualizer's limits for a free account. WWDB waits by itself, so listing 12 records can take a minute |

The daily count is kept in this browser, so another browser starts its own.

## The one-month limit

A free account stops listing a shot one month after it was uploaded. Visualizer keeps the shot, but WWDB can't find it any more.

- When you connect, WWDB uploads shots older than two weeks again and deletes the originals, the cover first and up to three a day.
- **If you don't open the database for a month, it disappears from the list.** The same browser tells you so. A new browser can't know, and offers you an empty database.
- If you have many records, connect on several days. After a save, WWDB says how many are still waiting.
- Visualizer Premium lists every shot, including those that had disappeared. WWDB renews nothing there.
- Shots that dropped out of the list can't be deleted by WWDB either, so they stay in your account, encrypted. If you upgrade later they come back, including records you deleted after they had dropped out.

## Good to know

- Anyone who has a shot's ID can open it, private or not. IDs are random, and the curves are encrypted.
- WWDB only changes shots of yours that carry its exact names.
- Visualizer can't change a shot's curves after upload. If you rename a WWDB shot, its record is hidden until you change the name back. Beans, grinder and notes mean nothing to WWDB, and are lost when a shot is renewed.
- The temperature curve is random decoration. Without it, Visualizer would treat two shots with the same curves as one.
- If you turned on Visualizer's push messages, you get one for every save.
- WWDB's shots count in your own Visualizer statistics.
- Someone who can edit your shots could restore an older version of a record without WWDB noticing.
- Use made-up customers only.
