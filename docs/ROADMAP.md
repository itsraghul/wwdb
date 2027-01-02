# Roadmap

Finish each step before starting the next. On 29 December 2026 Raghul chose to build all five connectors against simulators first and to try real accounts later. So everything below that needs no account is built, and each unticked box needs a real account or a decision.

## 1. Prove Google Sheets

- [ ] Raghul: create the Google Cloud project and client ID (steps in `apps/sheets/README.md`)
- [ ] Connect, save, reload, reconnect and read back on real Google
- [ ] Recolour a cell by hand and confirm it shows as damaged
- [ ] Confirm wrong passphrase, delete, disconnect and Drive bin all work
- [ ] Fix whatever differs from the test stand-in, and update the stand-in to match
- [x] Add the 4 KB daily cap

## 2. Shared core and Trello

- [x] Share the formats, encryption, errors and save logic in `src/` (plain JavaScript; see DECISIONS.md)
- [x] Remove the duplicate `pixels.js`
- [x] Define the adapter interface ([CONNECTORS.md](CONNECTORS.md))
- [ ] Confirm Trello browser login and token expiry
- [x] Store one record as a list of 52 cards per deck; a moved card must be detected (simulator only)
- [ ] Raghul: create the API key, then save, reload and read back on real Trello (`apps/trello/README.md`)

## 3. Lichess

- [ ] Ask Lichess whether they're comfortable with the project, before anyone but Raghul uses it
- [x] Build the connector: private studies, one chapter per game, login with PKCE (tested with a stand-in only)
- [x] One request at a time; stop at the daily cap (tested with a stand-in only)
- [ ] Raghul: sign in, save, reload and read back on real Lichess (`npm start`, then `/app.html`. `npm run lichess` has no browser protections yet)
- [ ] Confirm that imported moves come back unchanged, and that a stranger can't open the study
- [ ] Confirm wrong passphrase, delete, delete all and sign-out all work
- [ ] Fix whatever differs from the test stand-in, and update the stand-in to match

## 4. Google Calendar

- [ ] Confirm the permission's class in Cloud Console
- [x] Separate calendars, UTC times, one meeting a day (simulator only)
- [x] Erasing removes every WWDB calendar and leaves other events alone (simulator only)
- [ ] Raghul: save, reload and read back on real Google Calendar (`apps/calendar/README.md`)
- [ ] Find the real limit on new calendars for an ordinary Gmail account

## 5. YouTube (paused)

Raghul paused YouTube on 30 December 2026. It works in practice mode and keeps its tests, but is switched off for real accounts. Skip this step until Raghul resumes it.

- [x] Read the YouTube API terms for this use: nothing forbids it by name, but several rules count against it (`docs/apis/youtube.md`)
- [ ] Raghul: decide whether to go ahead on real YouTube, given those terms
- [ ] Choose 256 lasting videos plus two spares each (script written, needs a free API key; the terms' 30-day rule on stored data conflicts with a fixed list)
- [x] Track quota and stop cleanly before it runs out (simulator only)

## 6. Online-Go

- [x] Go game format, connector and app entry (simulator only)
- [ ] Ask Online-Go whether they're comfortable with the project
- [ ] Raghul: register a public app, then confirm its login works on the SGF library. The API description lists other logins there, and without this the connector can't work
- [x] Add the Online-Go login to the app (built, never used with a real account)
- [ ] Raghul: save, reload, read back and delete for real (`apps/ogs/README.md`)

## 7. Google Forms

- [x] Quiz format, connector and app entry (simulator only)
- [ ] Raghul: enable the Forms and Drive APIs, then save, reload and read back on real Google Forms (`apps/forms/README.md`)
- [ ] Answer the open questions in `docs/apis/forms.md`

## 8. Visualizer

- [x] Espresso format, connector and app entry (simulator only)
- [ ] Raghul: ask Visualizer's owner. Nothing may be saved there before a yes
- [ ] Decide whether its one-month limit is acceptable: a free account stops listing shots a month after upload

## 9. Five more disguises

- [x] Google Slides, Google Drive, Todoist, Habitica and GitHub: formats, connectors and app entries (simulator only)
- [ ] Raghul: enable the Google Slides API, then save, reload and read back (`apps/slides/README.md`)
- [ ] Raghul: make one empty folder with old dates on real Google Drive and check that it keeps both. Without that, the format can't work (`docs/apis/drive.md`)
- [ ] Raghul: make a private repository and a token, then save, reload and read back on GitHub (`apps/github/README.md`)
- [ ] Raghul: the same on Todoist, and check that no reminders arrive (`apps/todoist/README.md`)
- [ ] Raghul: ask Habitica's team, and supply a Habitica user ID. Nothing may be saved there before a yes

## 10. Launch

- [x] One app with all thirteen formats (`npm start`)
- [x] Leaderboard and consent text, with read times, records that last 30 and 90 days, and a humiliation score
- [x] RAID: mirror, parity, repair and a chaos button (simulator only)
- [x] Privacy page (`/privacy.html`)
- [x] Product site (`apps/site/`)
- [x] A public build with practice mode only (`npm run build`), because Lichess, Online-Go, Visualizer and Habitica haven't been asked yet
- [x] Put the site online with practice mode only (Cloudflare Pages)
- [x] SDK: formats, a local database, eight connectors, simulators and examples
- [x] Extension points for formats, stores, caches and platforms, with rules and checks (`CONTRIBUTING.md`)
- [x] Publish the SDK on npm
- [ ] Raghul: choose a public contact address for abuse reports, then add it to the privacy page
- [ ] Google app verification
- [ ] Recheck every limit, term and price
- [ ] Check the name and domain
