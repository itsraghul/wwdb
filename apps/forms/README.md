# WWDB Google Forms connector

Stores records as encrypted quizzes. Each record is its own form, with one checkbox question per byte. The data is which answers are marked correct.

**This has never run against real Google**, only against a simulator written from Google's documentation.

## Set up Google (once)

If you already set up the Sheets connector, use the same project and client ID, and do only step 2. Both use the same permission.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project. You don't need a billing account.
2. Enable the **Google Forms API** and the **Google Drive API**.
3. Under **Google Auth platform**, choose **Get started** and fill in the app name and your email address. Choose **External** as the audience.
4. Under **Audience**, leave the app in **Testing** and add your own Google address as a test user.
5. Under **Data Access**, choose **Add or remove scopes** and add `https://www.googleapis.com/auth/drive.file`.
6. Under **Clients**, create a client of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost` and the address the app runs on, such as `http://localhost:5175`.
7. Copy the client ID. You don't need the client secret or an API key.

## Test

    node --test apps/forms/test/quiz.test.js apps/forms/test/forms.test.js sim/test/forms.test.js

## Use it in code

```js
const auth = new GoogleAuth(clientId, SCOPES.sheets); // the same permission as Google Sheets
const db = new FormsBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
const { url, quiz } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

A question has eight options, one per bit, and "None of the above", which is the right answer for a zero. So every question has a right answer, because Google may refuse one without.

Titles, options and points depend only on a question's position. The number in the title shows if a question was moved or removed. The last question is worth 5 points and the others 1, so a quiz that lost its end is noticed.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 128 bytes, key included | 157 questions and 1,413 options. Google allows 300 pieces of content, and its help forum says 2,000 options |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Everything together | 16 KB | A few hundred forms at most |

A 100-byte record is 129 questions with 1,161 options. A save is three writes, whatever its size, and Google allows 150 a minute.

## Good to know

- The forms are unpublished, so nobody can answer them. If you publish one yourself, the record still works, but strangers can see the questions and may learn the answers. The answers are encrypted data.
- WWDB sees only files it made or that you opened with it. It never touches spreadsheets, or forms that belong to someone else.
- Don't tick, move, edit or delete anything in these quizzes. WWDB then reports the record as damaged.
- **Turning off quiz mode deletes every answer for good**, and the record with them.
- Deleting or replacing a record moves its form to your Drive bin, where Google keeps it for 30 days. It stays encrypted. Empty the bin to remove it sooner.
- If you add your own question to a WWDB form, WWDB won't bin that form and tells you which one it is. It doesn't look for responses to a form you published, but the bin keeps those for 30 days too.
- Renaming a form in Drive hides its record from WWDB until you change the name back.
- The Google token stays in memory. Reloading the page means connecting again.
- Someone who can edit your forms could restore an older version of a record without WWDB noticing, if they also remove the newer one.
- Use made-up customers only.
