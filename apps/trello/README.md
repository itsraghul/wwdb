# WWDB Trello connector

Stores records as shuffled decks of cards on one private Trello board. Each record is a list, and the order of its cards is the data: 28 bytes a deck, 52 cards a deck.

**It has never run against real Trello.** The tests use a simulator written from Trello's documentation.

## Set up

You need a Trello account and your own API key.

1. Open https://trello.com/apps/admin. The first visit asks you to accept Trello's developer agreement.
2. Click **New** and fill in the form. Choose "My app doesn't use Power-Up capabilities".
3. Open the app, go to the **Trello Auth** tab and choose **Generate a new API Key**.
4. On the same tab, add the address WWDB runs at to **Allowed origins**, such as `http://localhost:5175`. Without it, Trello won't send you back after you sign in.
5. Copy the API key into WWDB. The key is not a secret. The app's secret is, and WWDB doesn't need it.

Trello's own steps: [managing apps](https://developer.atlassian.com/cloud/trello/guides/power-ups/managing-apps/) and [authorization](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/).

Run the tests from the project folder:

    node --test apps/trello/test/trello.test.js

## Use it in code

```js
const auth = new TrelloAuth({ key, redirect: 'http://localhost:5175/callback.html' });
location.href = auth.begin();
// back on the redirect page:
const { search, hash } = location;
history.replaceState(null, '', location.pathname); // the token is in the address, so clear it first
auth.finish(search, hash);

const db = new TrelloBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
await db.put('cus_001', { name: 'Asha', plan: 'pro' });
```

`docs/CONNECTORS.md` lists everything `db` can do.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 193 bytes with its key | 8 decks, or 416 cards |
| All records | 2 KB, encrypted | Trello allows about 5,000 open cards on a board |
| A day | 2 KB, counted in this browser | Goes easy on Trello |
| Saves before you must erase | Just under 1,000 | Trello keeps every old list, and may not show more than 1,000 |

WWDB asks Trello for the board's real limits before each save, and stops before writing anything if the save won't fit.

## Good to know

- **Saves are slow.** Every card is its own request, and Trello allows 100 in 10 seconds. A 50-byte record takes at least 20 seconds and the largest at least a minute.
- **Deleted records stay in Trello's archive, still encrypted, until you erase the database.** Trello can archive a list but not delete it. Erasing deletes the whole board.
- Don't add lists or cards to the WWDB board. WWDB won't connect while it holds a list it didn't make, and won't erase the board while it holds anything else.
- If you close the board, WWDB asks you to reopen or delete it. It doesn't start an empty one in its place.
- If you copy the WWDB board, or reopen an old one, WWDB asks you to close the ones you don't want. It won't guess which has the right records.
- Other boards with the same name are left alone, and so are WWDB boards that somebody else made and shared with you.
- A login lasts one hour and stays in memory. Trello has no narrower permission than reading and writing **all** your boards, so sign out when you finish. If that fails, remove the app under Applications in your Trello account settings.
- Someone with your Trello login could archive the newest list and bring back an older one without WWDB noticing.
- Use made-up customers only.
