# Google Slides API and the part of Drive it needs

Facts behind `sim/slides.js`, read on 2027-01-02 from official Google pages only. **Nothing here was tried with a real account**, and no request was sent to the API beyond downloading its public description. "Not documented" means we looked and Google does not say.

The machine-readable descriptions are the strictest source: [Slides v1][api] (revision 20261217) and [Drive v3][api-drive] (revision 20261215).

## One permission is enough

`https://www.googleapis.com/auth/drive.file` is accepted by every call below ([Slides][api], [Drive][api-drive]). The Sheets and Forms connectors use the same one, and it covers only [files the app made, or that the user opened with the app][scopes].

- All three connectors therefore see each other's files. They must tell them apart by type.

## Calls

| Call | Facts |
| --- | --- |
| [`POST slides.googleapis.com/v1/presentations`][create] | Makes a blank presentation "using the title given in the request". **Everything else sent, apart from `presentationId`, is ignored.** Returns the new presentation |
| [`GET /v1/presentations/{id}`][get] | "Gets the latest version". Query option `commentsViewMode`, and `fields` to [choose what comes back][reading] |
| [`POST /v1/presentations/{id}:batchUpdate`][batch] | "If any request is not valid, then the entire request will fail and **nothing will be applied**". "Guaranteed to be applied together atomically", in the order given |
| [`GET www.googleapis.com/drive/v3/files`][list] | Finds the presentations |
| [`GET` and `PATCH /drive/v3/files/{id}`][update] | Reads or changes the fields asked for. `name` renames, `trashed: true` moves to the bin |

The Slides API can't list, rename or delete presentations.

## Names

- `title` is "the title of the presentation" ([Presentation][api]). **No page says it becomes the name in Drive**, or that renaming the file changes it. So check the name in Drive after creating, and rename through Drive.
- A new presentation goes in [the root folder of the user's Drive][create-guide].
- No page describes the slide that a new presentation starts with. The answer to `create` lists it.

## Shapes

- [`createShape`][api] takes an `objectId`, a `shapeType`, and `elementProperties` with the page, a size and a transform.
- `shapeType` has the same list of values for reading and for creating. Most name a shape in the ECMA-376 standard ([shapes][shapes]). `TYPE_UNSPECIFIED` is unused, and `CUSTOM` is explained only as "Custom shape". **Google doesn't say that every value can be created.** Its own examples make [`WAVE`][elements], [`TEXT_BOX`][add-shape] and [`RECTANGLE` and `ELLIPSE`][transform-samples].
- A new shape's fill "depends on the shape type". It is changed with `updateShapeProperties`, which needs a `fields` mask such as `shapeBackgroundFill.solidFill.color`. "Updating the fill on a shape will implicitly update" `propertyState` to `RENDERED`, which is the default value ([ShapeBackgroundFill][api]).
- `pageElements` lists what is on a page. Z-order is "from back to front", and a user can change it. Whether the list is in that order is not documented.

## Position

- Units are `EMU` or `PT`. One point is [12,700 EMU][transform-samples].
- `translateX` and `translateY` are [the element's upper-left corner][transform], in the unit of the transform. With shearing, sizes and positions "might give unexpected results".
- **Size does not come back as sent.** "The API may modify the values of both `size` and `transform`, but the visual size will be unchanged" ([PageElementProperties][api]). "If you write a size using the API, you're not guaranteed to be returned the same size" ([guide][transform]). Google's examples show sizes of 3,000,000 EMU with scales such as 0.6807. So a size can't hold data, and a position needs room for rounding.
- Not documented: the precision of `translateX`, or the default page size. `pageSize` in the answer to `create` gives the page size.

## Colour

- `rgbColor` has `red`, `green` and `blue`, each from 0.0 to 1.0 ([RgbColor][api]), as 32-bit floats.
- Not documented: whether an 8-bit value comes back exactly. 51/255 is 0.2, which a 32-bit float can't hold exactly, so never compare without rounding.
- A colour may also be a `themeColor`. Not documented: whether Google ever turns one into the other.
- Google's JSON may leave out zeros and defaults. The Slides pages don't say so, but a missing `red` can only mean 0.

## Object ids

- An id you choose has 5 to 50 characters, starts with a letter, digit or `_`, and may go on with `-` and `:` as well. Pages and everything on them share one set of ids ([CreateShapeRequest][api]).
- **"You cannot depend on an object ID being unchanged after a presentation is changed in the Slides UI"** ([overview][overview]). A copy of a whole presentation keeps them. So an id can't carry the order.

## Finding presentations

- The type is [`application/vnd.google-apps.presentation`][create-guide].
- Searching, pages, the bin and `ownedByMe` work as described in [forms.md](forms.md#finding-forms).

## Comments and notes

- `GET` leaves comments out unless asked. `COMMENTS_VIEW_MODE_DEFAULT_FOR_CURRENT_ACCESS` includes them for someone who can edit. `COMMENTS_VIEW_MODE_INCLUDED` is a 403 for someone who may not see them ([get][api]).
- Speaker notes are in `slideProperties.notesPage`, in a `BODY` shape with text.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Reads | 600 a minute per user, 3,000 per project | [Usage limits][limits] |
| Writes | **60 a minute per user**, 600 per project | the same |
| A batch | "Counted as one API request", however much is in it | [Batch guide][batch-guide] |
| One presentation | 100 MB, for files converted to Google Slides | [Drive help][size] |
| Drive | See [forms.md](forms.md#limits) | |

Not documented: the largest request, the most requests in one batch, the most slides or shapes in a presentation, and how many files an app may create in a day.

## Errors

- Above a limit: 429 "Too many requests". Google says to back off and try later, and does not mention `Retry-After` ([limits][limits]).
- The Slides pages list no other errors. The simulator uses Google's general [error model][model], as for Forms. Drive's errors are in [forms.md](forms.md#errors).

## Cost and terms

- "All use of the Google Slides API is available at **no additional cost**", and going over a limit is not billed ([limits][limits]).
- The Workspace user data policy, the abuse policy and the API terms cover every Workspace API, with the same open worry about using Drive as storage. They were read for Forms on 2026-12-29 and not again here. See [forms.md](forms.md#cost-and-terms). None of the Slides pages above forbids this use.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code. Where Google is silent, it picks what is hardest on a connector.

- **A new presentation starts with a title slide** holding two empty placeholders. Its `title` is also its name in Drive.
- **Each new slide with the blank layout gets an empty slide number placeholder.**
- **Every shape comes back 3,000,000 EMU square**, with a scale that gives the size asked for, rounded to 4 decimals.
- **Positions come back up to 100 EMU away** from what was sent, and always in EMU.
- Colours are kept as 8-bit values and come back as 32-bit floats, so 0.2 is 0.20000000298023224.
- Zeros, false, empty text and empty lists are left out. So are `RENDERED` and an `alpha` of 1.
- A presentation can't lose its last slide.
- `CUSTOM` and `TYPE_UNSPECIFIED` can't be created. Every other type can.
- A shape needs a page, a size and a transform with a scale above zero.
- A Drive rename changes `title` too.
- `create` refuses anything besides a title, although Google would ignore it, so that no connector counts on it.
- Slides answers 404 `NOT_FOUND` for a presentation the app can't see, and 403 with `ACCESS_TOKEN_SCOPE_INSUFFICIENT` for a missing permission.
- A presentation in the bin can still be read and changed.
- The first page of a Drive list holds at most half the files, and the second may be empty.
- Of Drive's addresses, it claims only searches for presentations and the presentations it holds, so it can run beside the Sheets and Forms simulators.
- Unknown fields and parameters are refused, and so are real ones it does not cover, such as `insertText`.

## Open questions for the first real run

1. Is the title the name in Drive, and does the answer to `create` list the first slide?
2. Can each of the 32 shape types in `src/codecs/shapes.js` be created, and does it come back under the same name?
3. Do positions come back within one point, and colours within 3 steps of 255?
4. Is one batch of about 560 requests and 133 KB accepted?
5. What does a slide with the blank layout hold?
6. Does `commentsViewMode` work with the `drive.file` permission?
7. How soon does a new presentation, or a new name, appear in a Drive list?
8. May a web page call `slides.googleapis.com` directly? Google says its APIs [support CORS][cors], and this was not checked for Slides.
9. Does Google flag an account that makes many strange decks?

[api]: https://slides.googleapis.com/$discovery/rest?version=v1
[api-drive]: https://www.googleapis.com/discovery/v1/apis/drive/v3/rest
[create]: https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/create
[get]: https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/get
[batch]: https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate
[shapes]: https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations.pages/shapes
[create-guide]: https://developers.google.com/workspace/slides/api/guides/presentations
[batch-guide]: https://developers.google.com/workspace/slides/api/guides/batch
[overview]: https://developers.google.com/workspace/slides/api/guides/overview
[transform]: https://developers.google.com/workspace/slides/api/guides/transform
[add-shape]: https://developers.google.com/workspace/slides/api/guides/add-shape
[elements]: https://developers.google.com/workspace/slides/api/samples/elements
[transform-samples]: https://developers.google.com/workspace/slides/api/samples/transform
[reading]: https://developers.google.com/workspace/slides/api/samples/reading
[limits]: https://developers.google.com/workspace/slides/api/limits
[size]: https://support.google.com/drive/answer/37603
[list]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list
[update]: https://developers.google.com/workspace/drive/api/reference/rest/v3/files/update
[scopes]: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
[model]: https://cloud.google.com/apis/design/errors
[cors]: https://developers.google.com/identity/oauth2/web/guides/use-token-model
