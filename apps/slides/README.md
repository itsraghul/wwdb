# WWDB Google Slides connector

Stores records as the worst corporate decks ever made. Each record is its own presentation, full of clip-art shapes that don't line up. The data is each shape's type, fill colour and place.

**This has never run against real Google**, only against a simulator written from Google's documentation.

## Set up Google (once)

If you already set up the Sheets or Forms connector, use the same project and client ID, and do only step 2. All three use the same permission.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project. You don't need a billing account.
2. Enable the **Google Slides API** and the **Google Drive API**.
3. Under **Google Auth platform**, choose **Get started** and fill in the app name and your email address. Choose **External** as the audience.
4. Under **Audience**, leave the app in **Testing** and add your own Google address as a test user.
5. Under **Data Access**, choose **Add or remove scopes** and add `https://www.googleapis.com/auth/drive.file`.
6. Under **Clients**, create a client of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost` and the address the app runs on, such as `http://localhost:5175`.
7. Copy the client ID. You don't need the client secret or an API key.

## Test

    node --test apps/slides/test/shapes.test.js apps/slides/test/slides.test.js sim/test/slides.test.js
    node scripts/soak.mjs --platform slides

## Use it in code

```js
const auth = new GoogleAuth(clientId, SCOPES.sheets); // the same permission as Google Sheets
const db = new SlidesBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
const { url, slides } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

`slides` holds one list of shapes per slide, each `{ type, fill, x, y }`, for drawing. Positions are in points, on a slide of 720 by 405. Every shape is 70 by 50.

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

Each shape holds two bytes:

| Part | Choices | Bits |
| --- | --- | --- |
| Type | 32, from rectangle to ribbon | 5 |
| Fill colour | 32 web-safe colours | 5 |
| How far it is to the right of its place | 8 steps of 6 points | 3 |
| How far it is below its place | 8 steps of 6 points | 3 |

- A slide has 24 places, in 4 rows of 6. The place a shape is in gives its turn, so bringing one to the front changes nothing.
- The first shape is the length and the last is a checksum, so a shape that was moved, swapped, repainted or removed is noticed. So are slides in another order.
- Google may change a shape's size by itself, so size holds nothing. A position may be 1 point off and a colour 3 parts in 255. Anything further off is an error.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 512 bytes, key included | 273 shapes on 12 slides. Google gives no limit, so this is a careful guess |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Everything together | 16 KB | A few hundred presentations at most |

A 100-byte record is 67 shapes on 3 slides. A save is three writes, whatever its size, and Google allows 60 a minute.

## Good to know

- WWDB sees only files it made or that you opened with it. It never touches spreadsheets, forms, or presentations that belong to someone else.
- Don't move, turn, recolour, group or delete the shapes, or reorder the slides. WWDB then reports the record as damaged. Stretching a shape to the right or down is fine.
- Your own shape, picture or text on a slide also makes the record unreadable until you delete it. Speaker notes, comments and backgrounds don't.
- If you add any of those, WWDB won't bin that presentation and tells you which one it is. It doesn't notice changes to the theme or the layouts.
- Deleting or replacing a record moves its presentation to your Drive bin, where Google keeps it for 30 days. It stays encrypted. Empty the bin to remove it sooner.
- Renaming a presentation hides its record from WWDB until you change the name back.
- The Google token stays in memory. Reloading the page means connecting again.
- Someone who can edit your presentations could restore an older version of a record without WWDB noticing, if they also remove the newer one.
- Use made-up customers only. Never present one of these to a client.
