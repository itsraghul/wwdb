# World's Worst Database (WWDB)

A joke key-value database that stores encrypted records as chess moves, playlists, meeting times, pixel art and shuffled cards, in the user's own accounts.

## Start here

- `README.md`: for people who download the code
- `CONTRIBUTING.md`: how to add a format, store, cache or platform, and the rules for each
- `docs/ROADMAP.md`: what to do next, in order
- `docs/SPEC.md`: the product and technical spec
- `docs/DECISIONS.md`: why things are the way they are, and where code and spec differ
- `docs/REPORT.md`: research, limits and what is unproven
- `docs/CONNECTORS.md`: the interface every connector shares, and how a save works
- `docs/apis/`: what each platform's documentation says, and what it leaves open

## Commands

- `npm install`, then `npm test`: every test, against simulators
- `npm start`: the product site at http://localhost:5175, and the app with all thirteen platforms at http://localhost:5175/app.html. The app opens in practice mode, with simulated accounts
- `npm run build`: the public site in `dist/`, with practice mode only and no login code. Hosts run this
- `node scripts/soak.mjs`: long random tests on the simulators, a few minutes. Add `--races` for windows setting up at once
- `node scripts/benchmark.mjs`: rewrites `docs/BENCHMARK.md`
- `npm run example`: a small database in a made-up format, using the SDK
- `npm run sheets`: Google Sheets app at http://localhost:5173
- `npm run lichess`: Lichess app at http://localhost:5174

## Layout

- `src/codecs/`: the formats. Each has `encode(bytes)` and `decode(value)`, with no network code. YouTube uses `setlist.js`; `playlist.js` is the older version that repeats videos
- `src/connector.js`: the save, read and delete logic shared by Trello, Calendar and YouTube
- `src/local.js`: a database in any format, on any store, with an optional cache
- `src/stores/`, `src/caches/`: one file each. `test/extensions.test.js` has to list every one
- `src/checks.js`: `checkFormat`, `checkStore` and `checkCache`, for extensions
- `src/raid.js`: one record on several platforms, as a mirror or with parity. Uses only the connectors' shared methods
- `src/vault.js`, `src/usage.js`, `src/google-auth.js`: encryption, daily caps and Google login
- `apps/site/`: the product site. Its demos use the real formats, encryption and RAID code, and contact no platform
- `apps/wwdb/`: the app with all thirteen platforms
- `apps/trello/`, `apps/calendar/`, `apps/youtube/`: one connector each
- `apps/ogs/`, `apps/forms/`, `apps/visualizer/`: Online-Go, Google Forms and Visualizer, also on `src/connector.js`
- `apps/slides/`, `apps/drive/`, `apps/todoist/`, `apps/habitica/`, `apps/github/`: shapes on slides, dates of empty folders, chores, reward prices and file permissions, also on `src/connector.js`
- `apps/sheets/`: the Google Sheets connector and app, with no dependencies
- `apps/lichess/`: the Lichess connector and app. Uses `src/codecs/chess.js`
- `scripts/serve.mjs`, `scripts/page-rules.mjs`: the local server, and the rules that limit what each page may load and contact
- `sim/`: a simulator for each platform, for tests and practice mode
- `test/contract.js`: the promises every connector must keep
- `prototypes/`: demo pages and the first command-line version. Reference only
- `examples/`: programs that use the SDK the way another project would
- `data/`: platform list and limits

## The SDK

`package.json` lists what other projects can import, under `exports`. `src/index.js`, `src/formats.js` and `sim/index.js` are the entry points, and `test/sdk.test.js` checks the package. Each file in `src/stores/` and `src/caches/` can be imported by its name. People install it from npm, so renaming or removing an export breaks their code. Lichess, Online-Go, Visualizer, Habitica and YouTube connectors stay out of the package until those platforms agree and YouTube is resumed.

## Rules

- **Zero cost.** Nothing may need a card or a billing account.
- **Native disguise.** Data hides in moves, order, time or colour, never in a text field.
- **Encrypt first.** Platforms never receive readable values, record keys or the passphrase.
- **Never log or store** tokens or passphrases. Google tokens stay in memory.
- **Respect limits.** One request at a time per platform. Never use extra accounts to gain quota.
- **Don't retry a write** unless the platform clearly refused it, as with a 429.
- **Fail loudly.** Damaged data must raise an error, never return a wrong value.
- **Changing a codec's output breaks saved data.** Bump the version first. The chess codec depends on sorting `chess.js` moves, so keep that dependency pinned.
- Use official docs for API limits, and check them again before relying on `data/limits.json`.

## Known state

- All thirteen connectors have only saved to simulators. None has saved anything on a real platform.
- Save nothing on the real Visualizer until its owner has agreed, and nothing on the real Habitica until its team has. Habitica also needs Raghul's own Habitica user ID as `client`.
- YouTube is paused since 30 December 2026: practice mode only, off for real accounts. It also can't run for real yet, because the list of 256 videos doesn't exist. `scripts/make-video-alphabet.mjs` builds it, and needs a free API key.
- `prototypes/chessdb.mjs` contains a Lichess connector that uses public game import. Don't build on it; use private studies.
