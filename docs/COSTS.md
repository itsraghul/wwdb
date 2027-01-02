# Costs

**Rule: v1 must run for $0.** When a free limit runs out, the app stops and says so.

| Part | Cost | At the limit | Source |
| --- | --- | --- | --- |
| Google Sheets API | Free | Requests fail; retry after a minute | [Official](https://developers.google.com/workspace/sheets/api/limits) |
| Google Drive API | Free on the default Standard Tier | Requests are refused | [Official](https://developers.google.com/workspace/drive/api/guides/quotas) |
| Google Calendar API | Free on the default Standard Tier | Requests are refused | [Official](https://developers.google.com/workspace/calendar/api/guides/quotas) |
| YouTube API | Free | Stops until the daily reset | [Third party](https://www.getphyllo.com/post/is-the-youtube-api-free-in-2026-quota-limits-costs-when-to-pay) |
| Trello API | Included in the free plan | Requests are refused | [Third party](https://www.activepieces.com/blog/trello-api-keys-tokens-and-rate-limits-2026-guide) |
| Lichess API | Free | Wait at least a minute | [Official](https://lichess.org/api) |
| Google Forms and Slides APIs | Free | Requests fail; retry after a minute | [Official](https://developers.google.com/workspace/slides/api/limits) |
| Todoist API | Included in the free plan | 300 open tasks a project, then saves are refused | [Official](https://www.todoist.com/help/articles/usage-limits-in-todoist-e5rcSY) |
| GitHub API | Free, private repositories included | Wait, up to an hour | [Official](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) |
| Static hosting, such as Cloudflare Pages | Free plan | 500 builds a month | [Official](https://developers.cloudflare.com/pages/platform/limits/) |

## Keep it at zero

1. Use a new Google Cloud project with **no billing account linked**. Don't reuse a work project.
2. Never enrol in Google's **Scaled Tier**. Its per-request billing starts on 1 April 2027. Projects that don't enrol are throttled instead.
3. Don't add Cloud Run or any service that needs a card.
4. Keep X, Strava, Spotify and Gmail out of v1. Each can bring costs.

A custom domain is optional and is the only likely purchase.
