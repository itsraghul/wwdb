# World's Worst Database

Your customers, stored as chess games, odd playlists, 3 a.m. meetings, pixel art and shuffled cards.

## Continue in Claude Code

1. Unzip this folder and open a terminal in it.
2. Run `npm install`, then `npm test`.
3. Run `claude` and paste:

> Read CLAUDE.md and docs/ROADMAP.md, run the tests, then help me try one platform with my real account.

## Try it now

- **All eight platforms:** run `npm start` and open http://localhost:5175/app.html. The product site is at http://localhost:5175. Practice mode uses simulated accounts, so you need no login.
- **Public site:** `npm run build` makes `dist/`, which any static host can serve. It has practice mode only.
- **Demos:** open the pages in `prototypes/` in a browser. They need internet for the chess rules.
- **Google Sheets:** follow `apps/sheets/README.md`, then run `npm run sheets`.
- **Lichess:** run `npm run lichess` and sign in. See `apps/lichess/README.md`.

## What's inside

| Path | Contents |
| --- | --- |
| `CLAUDE.md` | Project rules that Claude Code reads by itself |
| `docs/REPORT.md` | Research, limits, risks and what's proven |
| `docs/SPEC.md` | Full spec with all 58 platforms |
| `docs/ROADMAP.md` | Task list |
| `docs/DECISIONS.md` | Choices made and why |
| `docs/COSTS.md` | How it stays at $0 |
| `docs/BENCHMARK.md` | Speeds, measured on simulators |
| `data/` | Platforms as CSV and JSON, limits as JSON |
| `docs/CONNECTORS.md` | How every connector works |
| `docs/apis/` | What each platform's documentation says |
| `src/` | The formats, encryption and shared save logic |
| `sim/` | Simulated platforms for tests and practice mode |
| `apps/site/` | The product site, with demos that need no login |
| `apps/wwdb/` | The app with all eight platforms |
| `apps/ogs/` | Online-Go connector (simulator only) |
| `apps/forms/` | Google Forms connector (simulator only) |
| `apps/visualizer/` | Visualizer connector (simulator only, waiting for its owner's permission) |
| `apps/trello/` | Trello connector |
| `apps/calendar/` | Google Calendar connector |
| `apps/youtube/` | YouTube connector |
| `apps/sheets/` | Google Sheets connector |
| `apps/lichess/` | Lichess connector |
| `prototypes/` | Demo pages and first prototype |

Use made-up customers only. There are no keys or secrets in this folder.
