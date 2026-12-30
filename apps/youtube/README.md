# WWDB YouTube connector

**Paused for real accounts since 30 December 2026.** It still works in practice mode. See step 5 of [the roadmap](../../docs/ROADMAP.md).

Stores each record as a private playlist. The order of the videos holds the encrypted data, and no video is used twice in a playlist.

**This has never run against real YouTube.** The tests use a stand-in written from Google's documentation. It also can't be used for real yet, because the list of 256 real videos hasn't been made. Practice mode uses made-up ones.

## Set up Google (once)

1. In [Google Cloud Console](https://console.cloud.google.com/), open the project you use for WWDB, or create one. YouTube allows [exactly one project per app](https://developers.google.com/youtube/terms/developer-policies). If Google asks you to turn on billing, don't.
2. Enable the **YouTube Data API v3**.
3. Set up the OAuth consent screen. If only you will use this, a new project can choose [**Personal**](https://support.google.com/cloud/answer/15549945), which needs no review and shows no warning, but can't be changed later. Otherwise choose **External**, leave it in **Testing**, and add your own Google address as a test user.
4. Add the scope `https://www.googleapis.com/auth/youtube`.
5. Create an **OAuth client ID** of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost` and `http://localhost:5175`. Copy the client ID. You don't need the client secret.
6. Make sure your Google account has a YouTube channel. Playlists need one.
7. Create an **API key**, restrict it to the YouTube Data API, and make the video list:

       YOUTUBE_API_KEY=... node scripts/make-video-alphabet.mjs

   Read the channel names it prints before you save anything. The list can never change once a record uses it.

## Use it in code

```js
const db = new YouTubeBackend({ alphabet: ALPHABET, getToken: () => auth.token() });
await db.connect(passphrase);
const { url, videos } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
db.quotaLeft(); // units left today, as far as this browser knows
```

`get`, `list`, `delete`, `forget` and `erase` work as in `docs/CONNECTORS.md`. For practice mode, pass `PRACTICE_VIDEOS`, `practice: true` and the simulator's `fetch`.

## Limits

- 100 bytes a record, key included, and 2 KB in total.
- YouTube gives a project [10,000 units a day](https://developers.google.com/youtube/v3/determine_quota_cost), and every video added costs 50. That is one full-size save a day, or two of about 50 bytes. Setting up takes about 1,150 units.
- WWDB counts units in this browser and refuses a save that won't fit before writing anything. The count resets at midnight Pacific time. Another browser starts its own count.
- Deleting costs 50 units a record. Reading costs 1 or more.

## Good to know

- The permission covers your whole YouTube account, because Google has none for playlists alone. WWDB only touches playlists with its exact names.
- Each playlist's description says which video list it was written with. If you edit it, the record won't open.
- If a video disappears, WWDB uses one of its two spares for new saves. Google's documentation suggests that old playlists keep the missing video's ID, so they should still open, but it doesn't promise that.
- With more than 50 playlists on the account, YouTube sends the list in pages. If one playlist is deleted and another created between two pages, WWDB can miss a record for that one look. Refresh to see it again.
- Someone with your YouTube login could delete the newest playlist and put back an older one without WWDB noticing.
- Use made-up customers only.

## What YouTube's terms say

This is a careful reading, not legal advice. **No rule we found allows or forbids storing data in playlists, but several point against it**, and YouTube can cut off access at any time. From the [Developer Policies](https://developers.google.com/youtube/terms/developer-policies) and [API Terms](https://developers.google.com/youtube/terms/api-services-terms-of-service):

- You must not "misuse" the API, or act without the user's specific consent. You also must not use API data to create "new or derived data", which could cover turning a playlist back into a record.
- Quotas must not be exceeded or worked around. Using several projects to get more is [named as a violation](https://developers.google.com/youtube/terms/developer-policies-guide).
- Data from the API may be kept for 30 days, then must be refreshed or deleted. The video list keeps IDs and titles for good, so **this conflicts with the rule as written**.

Needed before anyone but Raghul uses it:

- A link to the [YouTube Terms of Service](https://www.youtube.com/t/terms), and terms of use that say users agree to them.
- A privacy policy that users accept first. It must link the [Google Privacy Policy](https://policies.google.com/privacy) and [Google's access page](https://myaccount.google.com/permissions).
- A disconnect button that revokes access at once.
- A clear note before each change saying what will be created or deleted, on which channel, and that it is private.
- An answer to the 30-day rule, and ideally YouTube's own view of the idea.
