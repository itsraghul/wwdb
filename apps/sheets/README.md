# WWDB Google Sheets connector

Stores records as encrypted pixel art in one spreadsheet. Each record is a tab, and each cell colour holds three bytes.

## Set up Google (once)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. Enable the **Google Sheets API** and the **Google Drive API**.
3. Set up the OAuth consent screen as **External**, leave it in **Testing**, and add your own Google address as a test user.
4. Add the scope `https://www.googleapis.com/auth/drive.file`.
5. Create an **OAuth client ID** of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost`, `http://localhost:5173`, and `http://localhost:5175` for the app with all five platforms.
6. Copy the client ID. You don't need the client secret, so don't put it in this app.

## Run

Needs Node 20 or later. There is nothing to install.

    npm run sheets

Open http://localhost:5173, paste the client ID, make up a passphrase and connect.

    npm test

The tests use a stand-in for Google, not the real service.

## Use it in code

```js
const db = new SheetsBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
await db.list();
await db.delete('cus_001');
```

## Good to know

- WWDB can only see files it created or that you open with it, not the rest of your Drive.
- The Google token stays in memory. Reloading the page means connecting again.
- Limits: 4 KB a record, 4 KB a day and 64 KB in total. The daily count is kept in this browser, so another browser starts its own.
- If the cover picture is damaged, nothing more is saved. Restore it from version history, or start again, which moves the spreadsheet to the Drive bin.
- Deleting everything moves the whole spreadsheet to the bin, including tabs you added yourself.
- Deleted records can remain in the spreadsheet's version history, still encrypted.
- Someone who can edit the sheet could restore an older version of a record without WWDB noticing.
- Use made-up customers only.
