# Habitica API, tags and custom rewards

Facts behind `sim/habitica.js`, read on 2027-01-02 from Habitica's own source code (branch `develop`, commit [`586bcda`][commit]) and its [usage guidelines][guide], except where a line says otherwise. **Nothing here was tried with a real account.** "Source" means the code says so. The live site may run another version or other settings.

The address is `https://habitica.com/api/v3`. It answers with `{ success, data, notifications, userV, appVersion }` ([source][response]).

## Login

- Every request carries `x-api-user` (the user ID) and `x-api-key` (the API token). Both are UUIDs ([auth][auth], [user][user]).
- **The token opens the whole account.** There are no permissions to choose. Habitica says to treat it ["like a password"][words], and that changing the password makes a new one.
- A browser may call the API from any site. `Access-Control-Allow-Origin` is `*`, the three login headers are allowed, and the rate limit headers and `Retry-After` can be read ([cors][cors]). A browser test on 2026-12-29 confirmed the first part on `GET /status`.

## What the guidelines ask

From [API Usage Guidelines][guide]:

- **Every request needs an `x-client` header**, "the tool creator's Habitica UserID and name of the tool in the format `UserID-appname`". Whether the server refuses a request without it is a setting ([auth][auth]), and a tool can be blocked by that name ([blocker][blocker]).
- "For automated scripts that run in the background, include a delay of 30 seconds between API calls." WWDB only acts when the user does something, so this doesn't apply to it directly. A program that saves by itself should follow it.
- A tool used by others must have its code in a public repository.

## Calls

| Call | Facts |
| --- | --- |
| [`GET /tags`][tags] | All of the user's tags, in one answer |
| [`POST /tags`][tags] | `{ name }`. Answers 201 with the new tag and its `id` |
| [`PUT /tags/:id`][tags] | `{ name }` renames it. One request |
| [`DELETE /tags/:id`][tags] | Deletes the tag and takes it off every task. **The tasks stay** |
| [`GET /tasks/user`][tasks] | All tasks except finished to-dos. `type=rewards` narrows it, `history=false` leaves out long histories |
| [`POST /tasks/user`][tasks] | One task, or a list of them. Answers 201 with a list, or with a bare object if there was only one |
| [`DELETE /tasks/:id`][tasks] | Deletes one task |

- **Tag names have no length limit** in the [model][tag-model], only "required". WWDB's can be 54 characters at most.
- A tag that came from a challenge or a group has `challenge` or `group` set, and its name is somebody else's choice.
- **There is no way to delete several rewards at once.** The only bulk routes are `clearCompletedTodos`, `unlink-all` for challenges, and resetting the whole account. None is usable, because they touch the user's own tasks.

## Creating several rewards at once

From [`createTasks`][tasks-lib]:

- Every task is checked before anything is saved, so one bad task refuses the whole list.
- **The saving itself is not all or nothing.** The tasks are saved one by one at the same time. If one fails, the answer is an error and some of the others exist.
- Each new task goes in front of the one before. So **the last one sent ends up on top**. WWDB sends them backwards.
- A tag ID only has to be a UUID. **A tag that doesn't exist is accepted**, so rewards that arrive after their tag was deleted are left without an owner.
- No limit on tasks in one call or in an account was found. A body may be 10 MB ([middlewares][middlewares]).
- The first task made through the API may unlock the "created a task" achievement, as it would in the app.
- The user's own [webhooks][webhook], if any, are told about each task. They only see encrypted data.

## Prices

- A task's `value` is a `Number`, which MongoDB stores as a double. For a reward it must be 0 or more, and fractions are rounded down ([model][task-model]). Whole numbers up to 2^53 fit exactly. WWDB stays below 2^51.
- **Nothing was found that changes a reward's price later:**
  - Buying one takes the gold and says ["Don't adjust values for rewards"][score]. It is refused if the price is more than the user has.
  - [Rebirth][rebirth] and the Fortify potion ([`reroll`][user-lib]) skip rewards.
  - The [daily cron][cron] doesn't touch them.
- **Resetting the account deletes every reward**, and keeps the tags ([reset][user-lib]).
- The website shows the whole number ([task.vue][task-vue]). The phone apps were not checked.
- Order is kept in a separate list on the user. A task missing from it is put at the end.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Requests | **30 in 60 seconds**, counted for each user ID | [rateLimiter][limiter] |
| The same, without a user ID | 5 points a request, counted for the address | the same |

- The code reads these from settings, and 30 and 60 are what it uses without any.
- `X-RateLimit-Limit`, `-Remaining` and `-Reset` come with every answer. Reset is a date in words, in whole seconds. `Retry-After` is in seconds, can be a fraction, and comes once nothing is left.
- Version 3 and the version the website uses are counted apart ([routes][routes]). Other tools the user runs share the 30.

## Errors

`{ success: false, error, message }`, and sometimes `errors` ([errorHandler][errors]).

- **401 has two meanings.** A wrong token says `invalid_credentials`. `NotAuthorized` is also used for things like deleting a challenge's task, or a blocked account.
- 404 `NotFound` for a tag or task that is gone, 429 `TooManyRequests`, 403 `Forbidden` for a blocked client.
- 408 `RequestTimeout` means the database didn't answer in time. Nothing says whether the change was made, so WWDB treats it like a dropped connection.

## Cost and terms

- The API is free.
- The [terms][terms], read on 2026-12-29, forbid "Abusing or submitting excessively frequent requests to the Service via the API". They say nothing about storing data.
- Habitica is run by a small company. Nothing requires asking, but [CONTRIBUTING.md](../../CONTRIBUTING.md#a-platform) says to **ask first and wait for a yes**. Nobody has asked yet.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code.

- Unknown fields and parameters are refused. The real one ignores them.
- A price sent as text is refused. The real one probably converts it.
- A missing or odd `x-client` is refused.
- Only JSON bodies are read.

It also refuses headers that a browser may not send, and has a switch that makes a list of tasks fail halfway.

## Open questions for the first real run

1. Is the live limit 30 a minute, and is a missing `x-client` refused?
2. Do prices near 2^51 come back exactly, also after the user opens a reward in a phone app?
3. **Could two requests at the same moment rename the wrong tag?** Tags are a list inside the user, and a rename loads the user, changes one entry and saves. If that save names the entry by its place in the list, a tag deleted in between would shift it. Worth trying with a spare account before two windows are used for real.
4. Could a website open at the same moment put new rewards in another order? `GET /tasks/user` repairs the order list while it reads. WWDB would notice and refuse the save.
5. Does Habitica mind accounts with a hundred odd rewards?

[commit]: https://github.com/HabitRPG/habitica/tree/586bcda99444b7937bf09eb06eb93bb83f504c28
[guide]: https://github.com/HabitRPG/habitica/wiki/API-Usage-Guidelines
[response]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/response.js
[auth]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/auth.js
[user]: https://github.com/HabitRPG/habitica/blob/develop/website/server/models/user/schema.js
[words]: https://github.com/HabitRPG/habitica/blob/develop/website/common/locales/en/settings.json
[cors]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/cors.js
[blocker]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/blocker.js
[tags]: https://github.com/HabitRPG/habitica/blob/develop/website/server/controllers/api-v3/tags.js
[tasks]: https://github.com/HabitRPG/habitica/blob/develop/website/server/controllers/api-v3/tasks.js
[tag-model]: https://github.com/HabitRPG/habitica/blob/develop/website/server/models/tag.js
[task-model]: https://github.com/HabitRPG/habitica/blob/develop/website/server/models/task.js
[tasks-lib]: https://github.com/HabitRPG/habitica/blob/develop/website/server/libs/tasks/index.js
[middlewares]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/index.js
[webhook]: https://github.com/HabitRPG/habitica/blob/develop/website/server/libs/webhook.js
[score]: https://github.com/HabitRPG/habitica/blob/develop/website/common/script/ops/scoreTask.js
[rebirth]: https://github.com/HabitRPG/habitica/blob/develop/website/common/script/ops/rebirth.js
[user-lib]: https://github.com/HabitRPG/habitica/blob/develop/website/server/libs/user/index.js
[cron]: https://github.com/HabitRPG/habitica/blob/develop/website/server/libs/cron.js
[task-vue]: https://github.com/HabitRPG/habitica/blob/develop/website/client/src/components/tasks/task.vue
[limiter]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/rateLimiter.js
[routes]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/appRoutes.js
[errors]: https://github.com/HabitRPG/habitica/blob/develop/website/server/middlewares/errorHandler.js
[terms]: https://habitica.com/static/terms
