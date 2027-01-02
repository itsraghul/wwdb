# WWDB Habitica connector

Stores records as custom rewards with absurd prices, such as "One nap" for 106,489,882,494,838 gold. Each record is a tag, and the rewards that carry it hold the data in their prices, six bytes each.

**This has never run on the real Habitica**, only against a simulator written from Habitica's source code.

## Before the first real save

Habitica is run by a small company. Its terms don't forbid this, but the project's rule is to ask first and wait for a yes. [docs/apis/habitica.md](../../docs/apis/habitica.md) has the terms and the open questions.

## Set up

You need two things: a maker ID for this copy of WWDB, and the login of the account that will hold the records.

1. Sign in at https://habitica.com. A new, empty account is safest, because step 4 hands over the whole account. Use one account only.
2. Open **Settings**, then **Site Data**, and copy your **User ID**.
3. The maker ID is the user ID of whoever runs this copy of WWDB, followed by `-WWDB`, such as `12345678-90ab-416b-cdef-1234567890ab-WWDB`. Habitica uses it to reach you if the tool causes trouble. It is not a secret, and it is the same for everybody who uses your copy.
4. On the same page, choose **Show API Token** and copy the token. **It works like your password and opens the whole account.** Paste it only into a copy of WWDB you trust.
5. Paste the user ID and the token into WWDB. They stay in memory only, so reloading the page means pasting them again.
6. To take the access back, change your Habitica password. That makes a new token.

## Test

    node --test apps/habitica/test/gold.test.js apps/habitica/test/habitica.test.js sim/test/habitica.test.js
    node scripts/soak.mjs --platform habitica

## Use it in code

```js
const db = new HabiticaBackend({
  client: '12345678-90ab-416b-cdef-1234567890ab-WWDB', // yours, required
  getToken: () => ({ user, key }),                     // the account's user ID and API token
});
await db.connect(passphrase);
const { url, rewards } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

Each price holds six bytes. The last one also says how many bytes it holds, so a record that lost its end is noticed. Every price stays below 2^51, which JSON and Habitica's database keep exactly.

The texts depend only on a reward's position: "One nap", "2 biscuits", "3 excuses" and so on. Each is used once in a record, so a moved or missing reward is noticed too.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 128 bytes, key included | 27 rewards. Each has to be deleted on its own |
| Bytes a day | 1 KB | Everything saved has to be deleted again one day, a reward at a time |
| Everything together | 1 KB, encryption included | At most about 200 rewards in your list, and 7 to 11 minutes to erase a full database |

A 100-byte record is 22 rewards. Habitica allows 30 requests a minute. WWDB uses 25 and then waits, so your other tools keep a few.

- **A new save** is nine requests and takes seconds, unless the minute is already used up.
- **Replacing or deleting a record can take a minute or two**, because Habitica deletes one reward at a time. The record counts as deleted from the first request. If the rest is cut off, the next save finishes it. The same goes for rewards that arrive after their tag is gone.

## Good to know

- The rewards appear at the top of your rewards column, and the tags in your list of tags. You can hide them by filtering on a tag of your own.
- Don't move, rename, edit or delete these rewards. WWDB then reports the record as damaged. Buying one changes nothing but your gold, and most cost far more than anyone has.
- **Don't delete a WWDB tag by hand.** Habitica keeps its rewards, and WWDB can't tell any more that they were its own. You would have to delete them yourself.
- **Resetting your account deletes every record.** The Orb of Rebirth and the Fortify potion don't touch them.
- If you give a WWDB tag to a task of your own, or write a note on one of its rewards, WWDB won't delete that tag and tells you why. Finished to-dos aren't in the list WWDB can see. They would only lose the tag.
- If you use webhooks, they are told about these rewards too.
- Someone with your API token could restore an older version of a record without WWDB noticing, if they also remove the newer one.
- Use made-up customers only.
