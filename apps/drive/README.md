# WWDB Google Drive connector

Stores records as folders full of empty folders called "New folder (17)". The data is when each empty folder was created and modified.

**This has never run against real Google**, only against a simulator written from Google's documentation.

## Set up Google (once)

If you already set up the Sheets or Forms connector, use the same project and client ID. There is nothing more to do, because all three use the same permission and the Google Drive API.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project. You don't need a billing account.
2. Enable the **Google Drive API**.
3. Under **Google Auth platform**, choose **Get started** and fill in the app name and your email address. Choose **External** as the audience.
4. Under **Audience**, leave the app in **Testing** and add your own Google address as a test user.
5. Under **Data Access**, choose **Add or remove scopes** and add `https://www.googleapis.com/auth/drive.file`.
6. Under **Clients**, create a client of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost` and the address the app runs on, such as `http://localhost:5175`.
7. Copy the client ID. You don't need the client secret or an API key.

## Test

    node --test apps/drive/test/dates.test.js apps/drive/test/drive.test.js sim/test/drive.test.js

## Use it in code

```js
const auth = new GoogleAuth(clientId, SCOPES.sheets); // the same permission as Google Sheets
const db = new DriveBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
const { url, folders } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

Each empty folder holds six bytes: three in its created date and three in its modified date, in whole seconds. Created dates fall between 2008 and July 2016, and modified dates between 2017 and July 2025.

The number in the name is only the folder's position. The position is also part of both dates, and so is a mark on the last folder. So a folder that is missing, moved, renumbered or cut off the end is noticed.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 256 bytes, key included | 48 empty folders, one request each |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Everything together | 16 KB | About 3,000 empty folders at most |

A 100-byte record is 22 empty folders. Saving it takes 24 writes, or 25 when it replaces an older version. Google has no daily limit on requests.

## Good to know

- **Don't put your own files in a WWDB folder.** Google shows WWDB only the files it made, so WWDB can't see yours or warn you. When the record is replaced or deleted, its folder goes to your Drive bin with your file inside. You have 30 days to take it out again. WWDB never deletes anything for good.
- If WWDB can see something else in the folder, such as another record or its own spreadsheet, it leaves the folder alone and tells you what is in it.
- **Don't rename the empty folders, even if you change the name back.** Google then gives the folder a new modified date, and the old one is gone for good, and the record with it. The same goes for binning one of them and taking it out again.
- Renaming a "WWDB ..." folder hides its record until you change the name back. You may move these folders into another folder of your own.
- To bring back a deleted record, take its "WWDB ..." folder out of the bin. Everything in it comes back with it.
- The bin keeps deleted records for 30 days, encrypted. Empty it to remove them sooner.
- WWDB never touches folders that belong to someone else.
- The Google token stays in memory. Reloading the page means connecting again.
- Someone who can edit your folders could restore an older version of a record without WWDB noticing, if they also remove the newer one.
- Use made-up customers only.
