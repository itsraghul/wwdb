# WWDB Google Calendar connector

Stores records as encrypted five-minute meetings. Each record is its own calendar with one meeting a day from 1 January 2027, and the time of each meeting is one byte.

**This has never run against real Google**, only against a simulator written from Google's documentation.

## Set up Google (once)

If you already set up the Sheets connector, use the same project and client ID, and do only steps 2, 5 and 6.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project. You don't need a billing account.
2. Enable the **Google Calendar API**.
3. Under **Google Auth platform**, choose **Get started** and fill in the app name and your email address. Choose **External** as the audience.
4. Under **Audience**, leave the app in **Testing** and add your own Google address as a test user.
5. Under **Data Access**, choose **Add or remove scopes** and add these two:
   - `https://www.googleapis.com/auth/calendar.app.created`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
6. Under **Clients**, create a client of type **Web application**. Under *Authorised JavaScript origins*, add `http://localhost` and the address the app runs on, such as `http://localhost:5175`.
7. Copy the client ID. You don't need the client secret or an API key.

When you connect, leave both permission boxes ticked.

## Test

    node --test apps/calendar/test/calendar.test.js

## Use it in code

```js
const auth = new GoogleAuth(clientId, SCOPES.calendar);
const db = new CalendarBackend({ getToken: () => auth.token() });
await db.connect(passphrase);
const { starts } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 128 bytes, key included | Every byte is a request. A full record is 157 meetings and takes about a minute |
| Saves a day | 30, counting set-up | Each save creates a calendar, and Google restricts accounts that create more than 60 "in a short period" |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Calendars you own | 100, yours included | Google recommends no more. Each record needs one, and a save needs one spare |

The daily counts are kept in this browser, so another browser starts its own. Google publishes its limits for paid Workspace accounts only, and says some other accounts have stricter ones.

## Good to know

- WWDB can see the names of your other calendars, because Google has no narrower permission that lets a new browser find the database. It can't open the events in them.
- WWDB only changes calendars that carry its exact names, belong to you and aren't your main calendar.
- Meetings have no reminders, guests or video links, and are marked as free. If you turned on the daily agenda email for a WWDB calendar, Google still sends it.
- Don't move, add or delete meetings in these calendars. WWDB then reports the record as damaged. You can rename a meeting, because titles mean nothing.
- If you add your own meeting to a WWDB calendar, WWDB won't delete that calendar and tells you which one it is. Move the meeting to another calendar and try again.
- Deleting a record deletes its calendar for good.
- Hiding a WWDB calendar is fine. Renaming one hides its record from WWDB until you change the name back.
- The Google token stays in memory. Reloading the page means connecting again.
- Someone who can edit your calendars could restore an older version of a record without WWDB noticing.
- Use made-up customers only.
