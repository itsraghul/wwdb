# WWDB GitHub connector

Chmod as a service. Stores each record as an encrypted branch in a private repository. The branch holds about a thousand empty shell scripts, and the data is which of them are marked as runnable.

**This has never run against the real GitHub**, only against a simulator written from GitHub's documentation. [docs/apis/github.md](../../docs/apis/github.md) lists the facts and the open questions.

## Set up GitHub (once)

1. Open [github.com/new](https://github.com/new) and make a repository only for WWDB, such as `wwdb-data`. Choose **Private** and turn on **Add README**, because GitHub's API refuses an empty repository.
2. Open [the page for a new fine-grained token](https://github.com/settings/personal-access-tokens/new?name=WWDB&expires_in=30&contents=write). The link fills in the name, 30 days and the permission.
3. Under **Resource owner**, choose your own account.
4. Under **Repository access**, choose **Only select repositories** and pick the repository from step 1.
5. Under **Permissions**, check that **Contents** says **Read and write**. GitHub adds **Metadata: Read-only** by itself. Nothing else is needed.
6. Choose **Generate token** and copy it. GitHub shows it once.
7. Give WWDB the repository as `owner/name` and the token. WWDB keeps the token in memory only, so you paste it again after reloading the page.

When you're done, delete the token under [your fine-grained tokens](https://github.com/settings/personal-access-tokens). WWDB can't end it for you.

## Test

    node --test apps/github/test/*.test.js sim/test/github.test.js

## Use it in code

```js
const db = new GitHubBackend({ repo: 'owner/wwdb-data', getToken: () => token });
await db.connect(passphrase);
const { url, files } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
await db.get('cus_001');
```

[docs/CONNECTORS.md](../../docs/CONNECTORS.md) lists every method.

## The format

Each file is one bit: `100755` is a one and `100644` is a zero. A file's name, such as `0007-run-this-first.sh`, depends only on its position. The first 16 files are the record's length and the last 16 are a checksum, so a missing, swapped or changed file is noticed even before the encryption notices it.

## How a save works

GitHub finishes a branch rename in the background, so WWDB doesn't use it. A save puts one commit on a branch called `wwdb-<random>-writing_...`, reads it back and compares every byte. Then it makes a second branch with the final name on the same commit. That one request is the moment the save happens. The first branch is then deleted.

WWDB never changes an existing branch and never forces anything. Its commits have no connection to your own branches, so they don't appear in your contribution graph.

## Limits

| Limit | Value | Why |
| --- | --- | --- |
| One record | 200 bytes, key included | 1,864 files. GitHub recommends at most 3,000 in a folder |
| Saves a day | 60, counting set-up | GitHub's rules forbid excessive automated activity |
| Bytes a day | 4 KB | The WWDB limit for every platform |
| Whole database | 8 KB, encryption included | About 180 branches at most |
| Speed | One write a second | GitHub asks for it. A save takes about 10 seconds |

A 100-byte record is 1,064 files. A save is six writes, whatever its size, and one more when it replaces a record. The daily counts are kept in this browser, so another browser starts its own.

## Good to know

- WWDB checks that the repository is private when you connect and before every save. It refuses a public one, a fork and an archived one.
- It touches only branches whose whole name has the form it makes. Your other branches and tags are left alone.
- Don't change anything on these branches. WWDB then reports the record as damaged.
- If you add a file to one of them, or write something in one of its files, WWDB won't delete that branch and tells you which one it is. A file pushed in the moment between that check and the delete is lost with the branch.
- **Deleted records stay at GitHub for a while, encrypted.** GitHub doesn't say how long it keeps commits that no branch leads to. To remove everything, delete the repository yourself, under **Settings**, **General**, **Danger Zone**. Erasing in WWDB gives you the link. WWDB's token can't do that, on purpose.
- Renaming one of these branches by hand hides its record from WWDB until you change the name back.
- Don't make one of them the default branch. GitHub then refuses to delete it.
- Anyone you give access to the repository can see that the branches exist, when they were made and how large the records are.
- Someone with that access could put back an older version of a record without WWDB noticing, if they also remove the newer one.
- If GitHub limits your requests for more than five minutes, WWDB stops and says how long to wait.
- Use made-up customers only.
