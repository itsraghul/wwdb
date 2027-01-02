# Todoist API

Facts behind `sim/todoist.js`, read on 2027-01-02 from official Todoist pages and the source of Doist's own SDKs. **Nothing here was tried with a real account.** "Not documented" means we looked and Todoist does not say. The documentation was read through a tool that summarises pages, so check the wording before relying on a detail. The OpenAPI file was not read.

API v1 has two halves, and WWDB uses both: ordinary `GET` requests to read, and the Sync API to write.

## Calls

All addresses start with `https://api.todoist.com/api/v1/` ([SDK][sdk-endpoints]). The login goes in `Authorization: Bearer <token>`.

| Call | Facts |
| --- | --- |
| `GET projects` | Active projects, a page at a time. `limit`, `cursor` ([SDK][sdk-projects]) |
| `GET projects/archived` | The archived ones |
| `GET sections?project_id=` | Sections, a page at a time ([SDK][sdk-sections]) |
| `GET sections/archived?project_id=` | The archived ones |
| `GET tasks?project_id=` or `?section_id=` | Active tasks. Completed ones are not listed ([SDK][sdk-tasks]) |
| [`POST sync`][sync] | A list of commands, sent as `application/x-www-form-urlencoded` with a JSON array in `commands` |

- A page is `{ results, next_cursor }`. `limit` is 1 to 200 and 50 if left out ([Python SDK][python]).
- Not documented: whether a page can be short, and what happens to later pages if something is deleted while a list is being read.

## Commands

[Sync overview][sync]:

- Each command has a `type`, `args` and a `uuid`. One that makes something also has a `temp_id`, and the answer gives the real id in `temp_id_mapping`.
- **Commands run in order, and a batch "is not a single transaction".** A failed command does not undo earlier ones, and later ones still run.
- More than 100 commands, or one without a `uuid`, is a 400 and nothing runs.
- A request can succeed while [some of its commands fail][sdk-errors]. `sync_status` holds `"ok"` or an error for each `uuid`: `error_tag`, `error_code`, `error`, `http_code` and `error_extra`.
- Todoist remembers the `uuid` of a successful command for at least 14 days. Sending it again gives `"ok"` and changes nothing. WWDB does not use this, and never repeats a write that may have worked.
- After a 500 or 503 halfway there is no `sync_status`.

| Command | Facts |
| --- | --- |
| [`project_add`][sdk-commands] | `name`, and a `workspace_id` only for team projects |
| [`project_delete`][sdk-commands] | `id`. That it takes the sections and tasks along is assumed, as no page we read says so |
| [`section_add`][sections] | `name`, `project_id` |
| [`section_update`][sections] | `id` and what changes, such as `name`. **So renaming is one request** |
| [`section_delete`][sections] | "Delete a section and all its child tasks" |
| [`item_add`][tasks] | Only `content` is required. Also `project_id`, `section_id`, `due`, `priority`, `child_order`, `auto_reminder`, `auto_parse_labels` and more |

- `priority` is 1 to 4. **4 is "very urgent"** and shows as p1 in the apps.
- `child_order` is the place among tasks with the same parent. Newer versions of the API add a text field, `order_key`, and ignore the old number for sections from v1.14 ([sections][sections]).
- `content` may hold markdown and links.

## Due dates

[Due dates][due]:

- Three kinds: a whole day, a **floating** time, and a time fixed to a time zone. Any of them can be recurring.
- A floating time is `YYYY-MM-DDTHH:MM:SS` with `timezone: null`. It means that time on the clock wherever the user is, so moving to another time zone doesn't change what is stored.
- Sending `{ "date": "2018-10-14T10:00:00.000000" }` is enough. Todoist adds `string`, `lang` and `is_recurring: false`. A date object can't make a recurring date.
- The page writes the format without fractions of a second, and its examples have `.000000`. Accept both.
- **No first or last year is given.**
- Not documented: a floating time in the hour that daylight saving skips. Doist's SDK [sorts such times][sdk-changes], so they do exist in people's accounts.
- Nothing says that an overdue task changes. It shows up in Today until it is completed or moved.

Durations, deadlines and custom reminders are other features, some of them paid. WWDB uses none.

## Reminders

- **Free accounts get them too.** "Automatic reminders" are added when a task gets a date and a time, by desktop, mobile or email, and count up to 700 ([reminders][reminders], [limits][limits]). Custom ones are paid.
- `item_add` has [`auto_reminder`][tasks]: if true, the user's default reminder is added. What happens if it is left out is not documented, so WWDB always sends `false`.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Active tasks in a project, sub-tasks included | **300**, on every plan | [Usage limits][limits] |
| Sections in a project | **20**, on every plan | the same |
| Active personal projects on the free plan | 5, not counting the Inbox. The API accepts "a couple" more | the same, and the [SDK][sdk-api] |
| Task name | 500 characters | [Usage limits][limits] |
| Requests | 1,000 in 15 minutes for each user, and 100 full syncs | [Request limits][rate] |
| Commands in a request | 100 | the same |
| Body, headers, time | 1 MiB, 65 KiB, 15 seconds | the same |

- The request limits are written for the Sync API. Whether `GET` requests share them is not documented, so the simulator counts both together.
- Not documented: the longest section or project name, and whether archived sections count towards the 20.

## Errors

- 401 for a token that is wrong or has ended. 429 for too many requests.
- Error bodies have `error_tag`, `error` and sometimes `error_extra.retry_after` in seconds. Whether there is also a `Retry-After` header is not documented.
- Not documented: the exact error for a full project, or for a project or section that is gone.

## Login

- The user copies their own token from Settings, Integrations, Developer ([help page][token]).
- **It opens the whole account**, and no narrower personal token is offered. The help page mentions no end date.
- "Issue a new API token" on the same page makes the old one useless. It also logs the user out of Todoist on all their devices.

## From a web page

- Tried for this project: a browser page sent `GET /api/v1/projects` with a made-up token, and could read the 401 answer. Writes were not tried.
- Doist's SDK says the API's CORS rules [don't allow an `X-Request-Id` header][sdk-http], so WWDB sends only `Authorization` and a form `Content-Type`.

## Cost and terms

- The API and everything WWDB uses work on the free plan, without a card.
- The [terms of service][terms], effective 27 August 2026, were read on 2 January 2027 through a summarising tool. It found no clause on automated access, the API, encrypted content or using Todoist as storage. The closest are section 12(e)(iv), which forbids "interfering with or disrupting" Todoist's servers, and 7.2(c), which forbids getting around a feature or an access control. Read them yourself before the first real run.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code. Where Todoist is silent, it picks what is hardest on a connector.

- The first page of a long list is half full. A cursor is a position, so deleting something while a list is being read hides another item.
- Lists come back in no useful order, and ids say nothing about age.
- A section that is gone gives an empty list of tasks. A project that is gone gives a 404.
- Archived projects and sections are not listed, and neither are their tasks.
- The 300 tasks and 20 sections are enforced, with a 403 for the command. Archived sections and completed tasks don't count.
- A task with a time gets a reminder unless `auto_reminder` is `false`.
- Floating times come back with `.000000`.
- A task's words are trimmed, and empty ones are refused.
- The 429 comes with a `Retry-After` header, as well as `retry_after` in the body.
- Unknown fields, parameters and headers are refused. So are real ones it does not cover, such as sync tokens and dates written as words.

## Open questions for the first real run

1. Does `auto_reminder: false` really prevent every notification?
2. Are dates from 2030 to 2037 accepted and returned exactly as sent, also in the hour that daylight saving skips?
3. Is one request with 41 `item_add` commands applied in full, with `child_order` kept?
4. How soon does a new section or a new name show up in `GET sections`?
5. What do a missing section, a missing project and a full project answer?
6. May a web page send `POST sync`?
7. Does the daily email or a calendar connected to Todoist pick up the tasks?

[sync]: https://developer.todoist.com/api/v1/sync/overview.md
[sections]: https://developer.todoist.com/api/v1/sync/sections.md
[tasks]: https://developer.todoist.com/api/v1/sync/tasks.md
[due]: https://developer.todoist.com/api/v1/due-dates.md
[rate]: https://developer.todoist.com/api/v1/request-limits.md
[limits]: https://www.todoist.com/help/articles/usage-limits-in-todoist-e5rcSY
[reminders]: https://www.todoist.com/help/todoist/features/introduction-to-reminders-9PezfU
[token]: https://www.todoist.com/help/articles/find-your-api-token-Jpzx9IIlB
[terms]: https://www.todoist.com/terms-of-service
[python]: https://github.com/Doist/todoist-api-python/blob/main/todoist_api_python/api.py
[sdk-api]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/todoist-api.ts
[sdk-endpoints]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/consts/endpoints.ts
[sdk-projects]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/types/projects/requests.ts
[sdk-sections]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/types/sections/requests.ts
[sdk-tasks]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/types/tasks/requests.ts
[sdk-commands]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/types/sync/commands/projects.ts
[sdk-errors]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/types/errors.ts
[sdk-http]: https://github.com/Doist/todoist-sdk-typescript/blob/main/src/transport/http-client.ts
[sdk-changes]: https://github.com/Doist/todoist-sdk-typescript/blob/main/CHANGELOG.md
