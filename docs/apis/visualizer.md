# Visualizer API

Facts behind `sim/visualizer.js`, read on 2026-12-29 from Visualizer's own sources only: its [published API description](https://apidocs.visualizer.coffee), version 2.3.1, and its [open source code](https://github.com/miharekar/visualizer) at commit [`6c9ee87`](https://github.com/miharekar/visualizer/tree/6c9ee8702d97c797bb64acb1bc9519f79d64fb43) of the same day. **Nothing here was tried with an account, and nothing was ever uploaded.** The source shows what the code does, not that this exact commit is what runs on the site.

Base address: `https://visualizer.coffee/api`. Links marked *spec* go to [`openapi.yaml`](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml), the file behind the published description.

## Read this before using it for real

1. **On a free account, a shot drops out of the list one month after upload.** It isn't deleted, and its direct address still works, but a fresh browser can't find it. The cover and every record would disappear this way. Only Premium, EUR 5 a month, lists everything ([limits](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/access.rb#L14-L18), [the cut-off](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/access.rb#L128-L130)).
2. **A dead token doesn't fail when reading.** The plain list then answers 200 with other people's public shots, a list filtered by name answers 403 "Sign in to search community shots" with an `upgrade_url`, and a single shot answers 200 without its curves. Only `/me` and writes answer 401.
3. **Two shots with the same curves are one shot.** The second upload overwrites the first one's name and time.
4. It is run by one person, who hasn't been asked.

## Can a shot be uploaded and then renamed in one request?

**Yes.** `PATCH /shots/{id}` with `{"shot": {"profile_title": "..."}}` changes the name and nothing else, on free accounts too ([editable fields](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot.rb#L49-L54), [spec](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml#L366-L436)). It needs `Accept: application/json`. The curves can't be changed through the API after upload.

## Calls

| Call | Scope | Answer |
| --- | --- | --- |
| `GET /me` | `read` | `id`, `name`, `public`, `premium`, `avatar_url` ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/api/credentials_controller.rb#L5-L13)) |
| `GET /shots` | `read` | `{ data, paging: { count, page, limit, pages }, user_id }` |
| `GET /shots/{id}` | `read` | The shot with `timeframe` and `data` |
| `POST /shots/upload` | `upload` or `write` | `{ "id": "..." }`, status 200 |
| `PATCH /shots/{id}` | `write` | The whole shot, or without curves if `essentials` is set |
| `DELETE /shots/{id}` | `write` | `{ "success": true }`, status 200 |

**Scopes don't include each other**, so WWDB needs `read` and `write` ([spec](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml#L22-L32)).

## Uploading

- A JSON body with `Content-Type: application/json`, or a file in a `multipart/form-data` field named `file`. Up to 10 MB ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/api/shots_controller.rb#L164-L174)).
- Formats: Beanconqueror, Gaggiuino, GaggiMate, Meticulous, Decent (JSON and TCL), Smart Espresso Profiler (CSV) and **flat JSON** ([how it tells them apart](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/parsers/base.rb#L15-L42)).
- WWDB uses flat JSON, recognised by its `elapsed` and `pressure` arrays. It was [added on 2026-12-24](https://github.com/miharekar/visualizer/commit/2bbc3f5), so it is five days old.
- Flat JSON keys: `timestamp` (whole seconds), `elapsed`, `pressure`, `flow`, `weight`, `pressure_goal`, `flow_goal`, `temperature_basket`, `temperature_mix`, `temperature_goal`, `profile_title`, and text such as `bean_brand` ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/parsers/flat_json.rb#L3-L12)).
- An upload carries its own name, so it appears complete, name included, in one step.

## What happens to the numbers

**Flat JSON is kept as it was sent.** The arrays are [copied over without rounding, resampling, unit conversion or trimming](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/parsers/flat_json.rb#L6-L9), [stored as compressed JSON](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot_data.rb#L36-L38), and [handed back as they are](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot/jsonable.rb#L105-L108).

- They come back as numbers, under other names: `elapsed` is `timeframe`, `pressure` is `data.espresso_pressure`, `flow` is `data.espresso_flow`.
- Ruby and JavaScript both write a number as the shortest text that gives the same double, so two decimals come back exactly. This is how the languages work, not a promise by Visualizer.
- **Other formats do change numbers.** Gaggiuino and GaggiMate divide some values by 10 or 1,000, the CSV format resamples, and the Decent TCL format returns text. Don't switch format without checking again.
- The lengths of the curves aren't compared with each other.

## When two shots are the same shot

Each upload gets a [fingerprint of its curves](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/parsers/base.rb#L116-L118), all of `data` but not `timeframe`, name or timestamp. If this user already has a shot with that fingerprint, [it is updated](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/parsers/base.rb#L79-L89): same ID, new name and start time, and the upload date stays as it was. Shots that only share a start time are kept apart.

So a second copy of a shot needs some curve to differ, and uploading a shot again doesn't reset its month.

## Listing

- `full=1` is needed to get names. Without it an entry has only `id`, `clock` and `updated_at` ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/api/shots_controller.rb#L20-L27)). The name is `profile_title`. Curves are never in the list.
- `profile_title=WWDB` keeps only names containing that text, in any case ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/concerns/filterable.rb#L17-L23)). It also works on free accounts.
- `items` is 10 by default and at most 100. `page` starts at 1, and **a page past the end repeats the last one** ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/api/paginatable.rb#L3-L19)). Pages are cut by position, so a shot added or deleted between two pages shifts the rest.
- Newest `start_time` first, with [nothing to settle ties](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot.rb#L46).
- `user_id` is the signed-in user, or `null` when the token wasn't accepted.
- If the user turned on "hide shot times", `start_time` is [missing even for them](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot/jsonable.rb#L92). `updated_at` is still there. The upload date is never given.

## Limits

| | No login | Free | Premium |
| --- | --- | --- | --- |
| Own shots listed | | uploaded in the last month | all |
| New shots in any 24 hours | | **10**, counting every app and the website | no limit |
| Requests a minute | 5 | 10 | 100 |
| Requests in 10 minutes | 20 | 50 | 500 |
| Reads a day, UTC | 50 | 200 | no limit |

Sources: [code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/access.rb#L14-L18), [spec](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml#L62-L104).

- Windows are fixed, not sliding: each minute, ten minutes and day of the clock starts from zero ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/access.rb#L41-L44)).
- Too many requests: 429 with `Retry-After` and `retry_after` in seconds. For the daily limit that can be almost a day. Refused requests still count towards the two short limits.
- The 24 hours for new shots do slide. The eleventh is refused with **422**, not 429: `Could not save the provided file. You've reached your daily limit of 10 shots...` ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot.rb#L149-L155)). The code counts shots that still exist, so deleting one seems to give its place back. The documentation doesn't promise that.

## Who can see a shot

- **Anyone who has a shot's ID can open it**, private or not. The curves need a login, but any free account will do ([spec](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml#L337-L342)). IDs are random UUIDs.
- Privacy is one setting for the whole profile. [Accounts are private by default](https://visualizer.coffee/privacy). If the profile is public, every shot appears in the community list, and switching it [changes all existing shots](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/user.rb#L200-L202).
- A listed shot has `user_name` only if its owner's profile is public.

## Login

- A **personal access token** from the user's profile page, sent as `Authorization: Bearer`. Free accounts get one active token, valid for 30 days, 90 days or a year ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/personal_access_tokens_controller.rb#L1-L12)).
- **Registering a login app needs Premium**, so WWDB can't have a sign-in button at no cost. The documentation says personal tokens are for "personal scripts and local tools" and to "use OAuth for anything you distribute" ([spec](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/openapi.yaml#L8-L16)). An app that asks its users to paste a token goes against that advice.
- Web pages may call the API: [any origin, every method](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/config/initializers/cors.rb#L1-L7), and `Retry-After` is readable.

## Errors

| Status | Meaning |
| --- | --- |
| 200 with less in it | A dead token, or one without `read`, on `GET /shots` or `GET /shots/{id}` ([tested by Visualizer itself](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/test/controllers/api/shots_controller_test.rb#L950)) |
| 400 | Every field sent was ignored or missing |
| 401, empty body | Token missing, wrong, expired or revoked |
| 403, empty body | The token lacks a scope |
| 403 with `error` | Someone else's shot, or an account that is disabled or not confirmed |
| 403 with `error` and `upgrade_url` | A list filtered by name without an accepted token ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/controllers/api/shots_controller.rb#L129-L131)) |
| 404 | No such shot |
| 422 | Not a shot, over the daily limit, or no `Accept: application/json` on a PATCH |
| 429 | Too many requests |
| 503 | Shot storage is down |

Errors look like `{ "error": "text" }`.

## Rules and contact

- **There are no terms of service or acceptable-use rules** on the site or in the code, only the [privacy policy](https://visualizer.coffee/privacy). So nothing forbids WWDB, and nothing allows it either.
- The owner's public contacts are the address in the [API description](https://apidocs.visualizer.coffee) and [GitHub issues](https://github.com/miharekar/visualizer/issues), which the README suggests for questions.
- The code is MIT licensed. That covers the code, not use of the service.
- The site sends a push message for every new shot if the user turned that on, and can email Premium users who chose it ([code](https://github.com/miharekar/visualizer/blob/6c9ee8702d97c797bb64acb1bc9519f79d64fb43/app/models/shot.rb#L157-L168)).

## Still open

- Whether the site runs exactly this commit, and whether flat JSON works there as the code says.
- Whether the numbers really come back digit for digit.
- Whether a new shot is in the list at once. The code suggests it is.
- What the site's firewall does with regular requests from a web page.
- Whether the owner minds.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code.

- Shots with the same start time come in a different order on each request.
- A deleted shot still counts towards the 10 a day, although the code suggests otherwise.
- Limits are exact. The real ones are "best effort".
- A month is 28 days, the shortest it can be.
- Only flat JSON uploads are simulated. Every other format is refused with 422.
- Not simulated: share codes, profiles, roasters, coffee bags, tags, images, community search, and login by password.
