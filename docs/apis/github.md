# GitHub's Git database API

Facts behind `sim/github.js`, read on 2027-01-02 from GitHub's own sources only: the [OpenAPI description][spec] (version 1.1.4) and the [source of docs.github.com][docs]. **Nothing here was tried with a real account or token.** One thing was seen for real: a web page that sent an invalid token to `GET https://api.github.com/user` could read the 401. "Not documented" means we looked and GitHub does not say.

## What a record looks like

A branch whose only commit holds many empty files. Git keeps one permission for a file: runnable (`100755`) or not (`100644`). That is the data, one bit a file.

## Calls

All under `https://api.github.com/repos/{owner}/{repo}`. Owner and name are [not case sensitive][refs].

| Call | Facts |
| --- | --- |
| [`GET` the repository][repo] | `private`, `full_name`, `fork`, `archived`, `default_branch` |
| [`POST /git/blobs`][blobs] | `content` is required, `encoding` is `utf-8` or `base64`. 201 with `sha` |
| [`POST /git/trees`][trees] | A list of `{ path, mode, type, sha }`. Modes are `100644`, `100755`, `040000`, `160000` and `120000`. Without `base_tree`, the tree holds only what was sent |
| [`GET /git/trees/{sha}`][trees] | "Returns a single tree using the SHA1 value or ref name for that tree" |
| [`POST /git/commits`][commits] | `message` and `tree` are required. Without `parents` it is a root commit. Author and date default to the user and now |
| [`GET /git/commits/{sha}`][commits] | `tree.sha`, `parents`, `message` |
| [`POST /git/refs`][refs] | `ref` is the full name, such as `refs/heads/main`, and `sha` the commit. 201 |
| [`GET /git/ref/{ref}`][refs] | One ref, or 404 |
| [`GET /git/matching-refs/{ref}`][refs] | Every ref that **starts with** the name, as a list. An empty list if there is none |
| [`DELETE /git/refs/{ref}`][refs] | 204. 422 for the default branch and for anything that fails validation |

- **An empty repository can't be used.** The Git database answers [409 if the repository is empty or unavailable][guide], and refs can't be created in one "[even if the commit object ID used exists][refs]". So the repository needs a README first.
- **Creating a ref is one request**, and it is the moment a save counts. A branch can also be renamed by [another endpoint][rename], but GitHub finishes that in the background, so WWDB doesn't use it.
- Updating a ref can be forced, which overwrites work. WWDB never updates a ref.
- DELETE has no "only if it still points here" option. What happens between looking and deleting can't be excluded.

## Names

- Git doesn't allow spaces in a ref. GitHub also refuses [names of 40 hexadecimal characters and names that begin with `refs/`][names], and recommends letters, digits, `.`, `-`, `_` and `/`.
- Git can't hold both `a` and `a/b` as branches. So WWDB's names have no slash, and a branch the user made can't block them.
- A [slash at the end of an address gives 404][trouble].

WWDB's container names map to branches and back exactly. `<box>` is 16 random hexadecimal digits that tie the two names of one save together:

| Container | Branch |
| --- | --- |
| `WWDB writing 0123abcd s0ck5` | `wwdb-<box>-writing_0123abcd_s0ck5` |
| `WWDB cover 0123abcd` | `wwdb-<box>-cover_0123abcd` |
| `WWDB <hash>-<save>-<id>-<size>` | `wwdb-<box>-<hash>-<save>-<id>-<size>` |

## Lists and large trees

- The description gives `matching-refs` a [`Link` header][spec] but no `page` or `per_page`. GitHub's general rule is [30 results unless you ask for more, and the next address in `Link`][pages]. So the connector follows `Link` and never builds such an address itself, [as GitHub asks][best].
- A tree with `truncated: true` is [not complete][trees]. The limit is 100,000 entries and 7 MB with `recursive`. None is given without it.
- GitHub recommends at most [3,000 entries in a directory and 5,000 branches][limits-repo].
- A request that takes [more than 10 seconds][trouble] is cut off with a server error.

## Limits

| Limit | Value | Source |
| --- | --- | --- |
| Requests | 5,000 an hour for each user, all tokens together | [Rate limits][limits] |
| Creating content | "In general" 80 a minute and 500 an hour, the website included. "Some endpoints have lower" limits | the same |
| Points | 900 a minute. A read is 1, a write 5 | the same |
| At once | 100 requests. GitHub asks for [one at a time, and a second between writes][best] | the same |
| Pushes | 6 a minute for each repository, recommended. Whether the API's refs count is not documented | [Repository limits][limits-repo] |

Going too fast gives **403 or 429**, never one for certain:

1. If `retry-after` is there, wait that many seconds.
2. If `x-ratelimit-remaining` is `0`, wait until `x-ratelimit-reset`, in seconds since 1970.
3. Otherwise wait at least a minute, and longer each time.

"Continuing to make requests while you are rate limited may result in the [banning of your integration][limits]."

**A web page may not see `retry-after`.** GitHub's list of [headers a page can read][cors] has `Link` and `x-ratelimit-*`, but not that one. So the connector waits a minute when neither is visible.

## Login

- A [fine-grained personal access token][token], limited to one repository, with **Contents: read and write**. Reading the repository itself needs [Metadata: read][permissions], which GitHub adds by itself.
- Such a token can always read every [public repository][token], so being able to read one proves nothing.
- An ended token gives 401. **A 404 can mean "not allowed"**, because GitHub [doesn't confirm that a private repository exists][trouble]. A missing permission gives "Resource not accessible by personal access token".
- Any web page may call the API. The [documented request headers][cors] include `Authorization` and `Content-Type`, but not `X-GitHub-Api-Version`. Leaving it out [uses the default version][versions].
- Renamed repositories may [redirect][best]. A browser turns a redirected POST into a GET, so the connector compares `full_name` and checks every answer.

## What stays behind

Deleting a branch doesn't delete its commit at once. GitHub's page on sensitive data says old commits [may stay reachable by their hash][sensitive] in cached views, and gives no time after which they go. They are encrypted. Only deleting the [repository][delete] removes everything, and GitHub can restore some deleted repositories for 90 days.

Commits count for the [contribution graph][graph] only on the default branch or `gh-pages`. WWDB never writes to either.

## Cost and terms

- A free personal account has [unlimited private repositories][plans]. We found no price for the API in its documentation.
- The [Acceptable Use Policies][aup], section 4, forbid "using our servers for any form of **excessive automated bulk activity**, to place undue burden on our servers through automated means". Section 9 lets GitHub limit or suspend accounts whose use is "significantly excessive in relation to other users of similar features".
- The [API terms][terms] say "abuse or excessively frequent requests" may end access, and that tokens may not be shared to get round the limits.
- So WWDB stops at 60 saves a day. A save sends six writes, one more when it replaces a record, with a second between them.
- GitHub says private repositories are [confidential][private] and lists when its staff may look.

No clause forbids storing data as file permissions. Whether GitHub would call it an abuse is its own decision.

## Where the simulator had to choose

Each is marked `ASSUMED` in the code. Where GitHub is silent, it picks what is hardest on a connector.

- **Trees come back in reverse order.** Git sorts them, but the page doesn't promise it.
- **A commit's hash is not accepted as a tree.** The page names only trees, branches and tags.
- Lists of refs are sorted by name, 30 to a page.
- Deleting a ref that isn't there gives 422, because 404 isn't among the documented answers.
- An empty file is accepted as a blob. A tree without entries is not.
- Objects that nothing points to are gone after an hour.
- Rate limits alternate between 403 and 429. Like in a browser, `retry-after` is not visible unless a test asks for it. Refused requests don't count.
- Request headers that aren't on GitHub's list fail, as they would in a browser.
- A body that isn't labelled as JSON is refused.
- Every ref is visible at once after it was made.
- Unknown fields and parameters are refused, and so are real ones it does not cover, such as nested paths and `base_tree`. The real API may ignore some.

## Open questions for the first real run

1. Is an empty `content` accepted for a blob? If not, the files need one character each.
2. Is a tree of 1,864 files made in one request within the 10 seconds?
3. Does `matching-refs` really send its list in pages?
4. How soon does a new or deleted branch show in the list? No page promises it is at once.
5. What does deleting a missing branch answer?
6. Is the content limit counted for blobs, trees and commits, or only for what people can see?
7. Does the browser get `retry-after`? GitHub's page may be out of date.
8. Does GitHub flag an account that makes many branches with odd permissions?

[spec]: https://github.com/github/rest-api-description
[docs]: https://github.com/github/docs
[repo]: https://docs.github.com/en/rest/repos/repos#get-a-repository
[blobs]: https://docs.github.com/en/rest/git/blobs
[trees]: https://docs.github.com/en/rest/git/trees
[commits]: https://docs.github.com/en/rest/git/commits
[refs]: https://docs.github.com/en/rest/git/refs
[guide]: https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database
[rename]: https://docs.github.com/en/rest/branches/branches#rename-a-branch
[names]: https://docs.github.com/en/get-started/using-git/dealing-with-special-characters-in-branch-and-tag-names
[trouble]: https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api
[pages]: https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
[best]: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
[limits]: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
[limits-repo]: https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits
[cors]: https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests
[versions]: https://docs.github.com/en/rest/about-the-rest-api/api-versions
[token]: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
[permissions]: https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
[sensitive]: https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository
[delete]: https://docs.github.com/en/repositories/creating-and-managing-repositories/deleting-a-repository
[graph]: https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference
[plans]: https://docs.github.com/en/get-started/learning-about-github/githubs-plans
[aup]: https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies#4-spam-and-inauthentic-activity-on-github
[terms]: https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#h-api-terms
[private]: https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#e-private-repositories
