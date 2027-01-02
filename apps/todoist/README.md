# WWDB Todoist connector

Stores records as encrypted chores with very specific deadlines, such as "Buy milk, 14 March 2031, 03:47, extremely urgent". Each record is a section in one project. The data is when its chores are due, and how urgent they are.

**This has never run against real Todoist**, only against a simulator written from Todoist's documentation.

## Set up Todoist (once)

You need a Todoist account. The free plan is enough, and no card is needed. Leave one of its 5 projects free.

1. Read Todoist's [terms of service](https://www.todoist.com/terms-of-service). A check on 2 January 2027 found nothing in them about the API, automated use or unusual content, but they decide, not WWDB.
2. Log in to Todoist on the web and click your avatar.
3. Choose **Settings**, then **Integrations**, then the **Developer** tab.
4. Click **Copy API token**, and paste it into WWDB when it asks.

**The token opens your whole Todoist account**, not only WWDB's project. Todoist has no smaller one to offer. WWDB keeps it in memory only, so you paste it again after reloading the page. Never put it in a file or a chat.

To make a token useless, choose **Issue a new API token** on the same page. That also logs you out of Todoist on all your devices.

Todoist's own steps: [find your API token](https://www.todoist.com/help/articles/find-your-api-token-Jpzx9IIlB).

## Test

    node --test apps/todoist/test/chores.test.js apps/todoist/test/todoist.test.js sim/test/todoist.test.js

## Use it in code

```js
const db = new TodoistBackend({ getToken: () => token });
await db.connect(passphrase);
const { url, chores } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

A chore holds 3 bytes. Two bits choose one of the four priorities, and 22 choose a minute between 1 January 2030 and 22 December 2037. The dates are far away so that nothing is due soon.

The words depend only on a chore's place in the list. Their number shows if a chore was moved, completed or deleted. The first two bytes of a record are its length, so a list that lost its end is noticed.

Times are "floating", which means 03:47 on the clock wherever you are. Moving to another time zone doesn't change them.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 90 bytes, key included | 41 chores. Todoist allows 300 open tasks in a project |
| Everything together | 690 bytes, encrypted | 5 large records or 16 tiny ones, with room for a second copy while saving. Todoist allows 20 sections |
| Bytes a day | 2 KB, counted in this browser | Goes easy on Todoist |

Paying for Todoist doesn't raise the limits on tasks and sections. A 50-byte record is 27 chores. A save is three writes, whatever its size.

## Good to know

- WWDB tells Todoist to add no reminders. If you get any for these chores, turn off automatic reminders in Todoist's settings and tell us.
- From 2030 the chores slowly become due and show up in **Today**. They still work.
- Don't complete, move, edit or delete these chores. WWDB then reports the record as damaged.
- You may keep your own tasks and sections in the WWDB project, but they use up the same limits. Erasing then deletes only WWDB's sections and leaves the project.
- If you put your own task into one of WWDB's sections, or a description on a chore, WWDB won't delete that section and tells you which one it is. It can't see comments or tasks you completed, and those go with the section.
- Renaming a section hides its record from WWDB until you change the name back. Archiving does the same until you unarchive it.
- If you archive the project or share it with someone, WWDB stops and says so. It doesn't start an empty one.
- Deleting a record deletes its section for good.
- Someone who can edit your account could restore an older version of a record without WWDB noticing, if they also remove the newer one.
- Use made-up customers only.
