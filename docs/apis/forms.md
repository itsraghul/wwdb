# Google Forms API and the part of Drive it needs

Facts behind `sim/forms.js`, read on 2026-12-29 from official Google pages only, except where a line says otherwise. **Nothing here was tried with a real account**, and no request was sent to the API. "Not documented" means we looked and Google does not say.

The machine-readable descriptions are the strictest source: [Forms v1][api] (revision 20261216) and [Drive v3][api-drive] (revision 20261215).

## One permission is enough

`https://www.googleapis.com/auth/drive.file` is accepted by every call below ([Forms][api], [Drive][api-drive]). It is the one WWDB's Sheets connector already uses, and Google calls it [non-sensitive][scopes].

- It covers only [files the app made, or that the user opened with the app][scopes].
- Forms and spreadsheets made by WWDB are therefore visible to both connectors. They must tell each other's files apart by type.

## Calls

| Call | Facts |
| --- | --- |
| [`POST forms.googleapis.com/v1/forms`][create] | Makes a form. **Only `info.title` and `info.documentTitle` are copied.** Items, settings and a description are "disallowed". Query option `unpublished` |
| [`GET /v1/forms/{formId}`][get] | The whole form: `info`, `settings`, `items`, `revisionId`, `publishSettings` |
| [`POST /v1/forms/{formId}:batchUpdate`][batch] | **"All the specified updates are made or none of them are."** |
| [`POST /v1/forms/{formId}:setPublishSettings`][publish-call] | Opens or closes the form to responses |
| [`GET www.googleapis.com/drive/v3/files`][list] | Finds the forms |
| [`PATCH /drive/v3/files/{id}`][update] | Changes only the fields sent. `name` renames, `trashed: true` moves to the bin |
| [`DELETE /drive/v3/files/{id}`][api-drive] | Deletes for good, skipping the bin |

The API has no way to list or delete forms: "deleting a form or changing its access protections is done via the Drive API" ([Form][form]).

## Names

A form has two. `info.title` is what responders see. `info.documentTitle` is the name in Drive.

- `documentTitle` "can be set on create, but **cannot be modified by a batchUpdate** request". Google says to use Drive's `files.update` ([Info][form]). So renaming is one Drive request, and `updateFormInfo` can't do it.
- **Google contradicts itself on create.** The [reference][create] says both titles are copied. The [guide][create-guide] says only a title is used and "any other fields in the request are ignored". Check the answer.

## Quiz answers

- A form becomes a quiz only by [`updateSettings` with `quizSettings.isQuiz`][create-guide]. Turning it off **deletes all grading** ([QuizSettings][form]).
- Sub-requests are "[validated one at a time in the order they are provided][update-guide]". So the quiz setting and the questions fit in one batch, setting first.
- `createItem` needs a `location.index` from 0 up to the number of items at that point. Google's [example][update-guide]: indexes 0 then 1 work, 1 then 0 fail.
- `grading.correctAnswers.answers` is a list of `{ value }`. For a `CHECKBOX` question a response is right "if it contains **exactly** the values in this list" ([CorrectAnswers][form]).
- `grading.pointValue` is a required 32-bit whole number that "must not be negative" ([Grading][form]). No maximum is given.
- `whenRight` and `whenWrong` feedback need correct answers to be set.
- Item and question ids "can be provided" on creation if unused. Their format is not documented.

## Closed to responses

- Forms made with the API [after 30 June 2026 start unpublished][changes].
- The [reference for create][create] still says the opposite: with `unpublished` false or left out, "the form is published and accepts responses". **So send `unpublished=true` and check the answer.**
- `publishSettings.publishState` has `isPublished` and `isAcceptingResponses`. Accepting while unpublished is an error. Forms without `publishSettings` are old ones that can't be closed this way, and "all newly created forms support publish settings" ([Form][form]).
- The reference says both fields must be set in an update. The [guide's example for closing a form][publish-guide] sends only `isPublished: false`.

## Finding forms

- The type is [`application/vnd.google-apps.form`][mime].
- `q` supports `mimeType = '…'`, `trashed = false`, `'me' in owners`, `name` and `appProperties has { key='…' and value='…' }` ([terms][terms]).
- **Binned files are listed** unless `trashed = false` ([list][list]). The bin [empties after 30 days][bin], and only the owner can bin a file.
- `pageSize` is 1 to 1000. **A page may hold fewer.** Only a missing `nextPageToken` means the end. `incompleteSearch: true` means results may be missing ([list][list]).
- Not documented: what happens to later pages if a file is binned while a list is being read. The simulator moves the rest up, which skips one. So the connector reads any list of several pages again until it gets the same one twice.
- `ownedByMe` says whether the user owns the file. It is left out for shared drives.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Reads | 390 a minute per user, 975 per project | [Usage limits][limits] |
| Writes | **150 a minute per user**, 375 per project | the same |
| Requests a day | Unlimited | the same |
| Drive | 325,000 units a minute per user. A list costs 100, a change 50, a read 5 | [Drive limits][drive-limits] |
| Content in one form | **300 pieces**, such as questions, and 75 sections | [Edit your form][help-edit] |
| Options in one form | 2,000 in total. **Not official:** a volunteer's answer in Google's [help forum][forum] | forum |

The same forum thread says the 300 is not enforced yet and could be at any time.

Not documented: the largest request, the most requests in one batch, the longest title or option, the most points, and how many files an app may create in a day.

## Errors

- Above a Forms limit: 429 ([limits][limits]). Google says to back off, and does not mention `Retry-After`.
- Drive says "too fast" as [429 `rateLimitExceeded`, 403 `rateLimitExceeded` or 403 `userRateLimitExceeded`][errors]. 403 `dailyLimitExceeded` means the project is out of quota.
- Drive answers 404 `notFound` for a file the app can't see, and 401 `authError` for an ended login ([errors][errors]).
- Forms bodies follow Google's [error model][model]: `{ error: { code, message, status } }`, with a status such as `RESOURCE_EXHAUSTED`. The Forms pages list no errors of their own.

## Cost and terms

- "All use of the Google Forms API is available at **no additional cost**", and going over a limit is not billed ([limits][limits]). Drive's Standard Tier is the default, [needs no billing account or card][tiers] and never produces a charge.
- The [Workspace user data policy][policy] says Drive scopes are not allowed for "backup of user or app content from a developer's app or project to Drive", or for getting round storage limits. WWDB is not a backup, but storing an app's records in Drive is close to it. The Sheets connector has the same problem.
- Google's [abuse policy][abuse] names "unwanted content that is created by an automated program" and "nonsensical content" as spam. The rule is about spamming people, and these forms are private and unpublished.
- The API terms forbid getting round [documented limits][terms-api].

## Where the simulator had to choose

Each is marked `ASSUMED` in the code. Where Google is silent, it picks what is hardest on a connector.

- **A checkbox question with no correct answer is refused.** So is an answer that isn't an option, or the same answer twice.
- **Duplicate or blank options are refused.** Options that differ only in capitals or outer spaces count as duplicates. So are line breaks in titles and options.
- **Correct answers come back in another order** than they were sent. Options and items keep theirs.
- Grading is refused while the form is not a quiz.
- False, zero and empty values are left out of answers. A closed form has an empty `publishState`.
- More than 300 items or 2,000 options are refused.
- `create` without `unpublished=true` makes an open form.
- An update of `publishState` needs both fields.
- Forms answers 404 `NOT_FOUND` for a form the app can't see. A missing permission is 403, with the reason `ACCESS_TOKEN_SCOPE_INSUFFICIENT` on Forms and `insufficientPermissions` on Drive.
- A form in the bin can still be read and changed, so a write to it succeeds and is lost.
- The first page of a Drive list holds at most half the files. When more files exist than fit in one page, the second is empty. A page token works only with the request it came from.
- Drive's too-fast errors aren't counted, because WWDB can't reach that limit. Tests inject them.
- Refused requests count towards the limits.
- Of Drive's addresses, it claims only searches for forms and the forms it holds, so it can run beside the Sheets simulator.
- Unknown fields and parameters are refused, and so are real ones it does not cover, such as `updateItem`, images and other question types.

## Open questions for the first real run

1. Is a question with every option marked correct accepted? WWDB makes one whenever a byte is 255.
2. Is one batch of up to 158 requests, about 100 KB, accepted?
3. Do titles and options come back exactly as sent?
4. Does the answer to `create` show the form as closed, and does it carry the `documentTitle`?
5. How soon does a new form, or a new name, appear in a Drive list? No page promises it is at once.
6. Does Forms answer 403 or 404 for a form that was deleted for good?
7. May a web page call `forms.googleapis.com` directly? Google says its APIs [support CORS][cors], and this was not checked for Forms.
8. Does Google flag an account that makes many strange quizzes?

[api]: https://forms.googleapis.com/$discovery/rest?version=v1
[api-drive]: https://www.googleapis.com/discovery/v1/apis/drive/v3/rest
[form]: https://developers.google.com/workspace/forms/api/reference/rest/v1/forms
[create]: https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create
[get]: https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/get
[batch]: https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate
[publish-call]: https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/setPublishSettings
[create-guide]: https://developers.google.com/workspace/forms/api/guides/create-form-quiz
[update-guide]: https://developers.google.com/workspace/forms/api/guides/update-form-quiz
[publish-guide]: https://developers.google.com/workspace/forms/api/guides/publish-form
[changes]: https://developers.google.com/workspace/forms/api/guides/api-changes-to-google-forms
[limits]: https://developers.google.com/workspace/forms/api/limits
[list]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
[update]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
[scopes]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[mime]: https://developers.google.com/workspace/drive/api/guides/mime-types
[terms]: https://developers.google.com/workspace/drive/api/guides/ref-search-terms
[bin]: https://developers.google.com/workspace/drive/api/guides/delete
[errors]: https://developers.google.com/workspace/drive/api/guides/handle-errors
[drive-limits]: https://developers.google.com/workspace/drive/api/guides/limits
[model]: https://cloud.google.com/apis/design/errors
[tiers]: https://developers.google.com/workspace/guides/quota-usage-tiers
[policy]: https://developers.google.com/workspace/workspace-api-user-data-developer-policy
[abuse]: https://support.google.com/docs/answer/148505
[terms-api]: https://developers.google.com/terms
[help-edit]: https://support.google.com/docs/answer/2839737
[forum]: https://support.google.com/docs/thread/363061480/google-forms-question-max
[cors]: https://developers.google.com/identity/oauth2/web/guides/use-token-model
