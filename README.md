# World's Worst Database

A key-value database that encrypts your records and hides them in chess games, shuffled cards, pixel art, 3 a.m. meetings and worse. Use the terrible formats that come with it, or invent your own.

**[Try it in your browser](https://worlds-worst-database.pages.dev)**, no account needed, or **[get it from npm](https://www.npmjs.com/package/worlds-worst-database)**.

It is a joke that takes its job seriously: records are encrypted with your passphrase, and a damaged record gives an error, never a wrong value. It can't notice everything, though: someone who can edit your account or folder can delete a record, or put an old version of it back. Still, use made-up data only, and nothing you'd miss.

## Make your own

You need Node 20 or newer.

```bash
npm install worlds-worst-database
```

A disguise is two functions: bytes in, something silly out, and back again. Here every byte is a pair of socks that don't match.

```js
import { LocalBackend, checkFormat } from 'worlds-worst-database';

const SOCKS = ['black', 'white', 'grey', 'navy', 'red', 'striped', 'spotty', 'tartan',
  'woolly', 'fluffy', 'sports', 'ankle', 'football', 'Christmas', 'inside-out', 'holey'];

const socks = {
  encode: bytes => Array.from(bytes, b => ({ left: SOCKS[b >> 4], right: SOCKS[b & 15] })),
  decode: pairs => pairs.map(({ left, right }) => SOCKS.indexOf(left) * 16 + SOCKS.indexOf(right)),
};

await checkFormat(socks); // throws if any byte gets lost

const db = new LocalBackend({ format: socks });
await db.connect('make up your own passphrase');
const { disguise } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });
console.log(disguise);                // [{ left: 'black', right: 'white' }, { left: 'holey', ... }, ...]
console.log(await db.get('cus_001')); // { name: 'Asha', plan: 'pro' }
```

Encryption, damage checks and safe saves come with the database, so your format only has to give back the bytes it was given. A disguise must be plain JSON.

- **The passphrase** needs at least 8 characters for a new database. Make it long: anyone who gets a copy of the data can try guesses on their own computer.
- **Values** can be text, numbers, `true`, `false`, `null`, lists and plain objects. Anything else, such as a `Date` or a `Promise`, is refused, because it would come back different.
- **Keys** can't start with `raid:`, which is kept for RAID records.

### Choose where it lives

Without a store, everything stays in memory. Give it one to keep your data, and a cache if reading gets slow:

```js
import { folderStore } from 'worlds-worst-database/stores/folder';
import { smallCache } from 'worlds-worst-database/caches/small';

const db = new LocalBackend({ format: socks, store: folderStore('sock-drawer'), cache: smallCache() });
```

| | Ready to use | Make your own with |
| --- | --- | --- |
| **Format** | chess, cards, pixels, meetings, playlist, quiz, go, espresso, slides, folders, chores, rewards, scripts | `encode` and `decode` |
| **Store** | `stores/memory`, `stores/web` (localStorage), `stores/folder` (Node) | `list`, `read`, `write` and `remove` |
| **Cache** | `caches/small` (memory), `caches/web` (localStorage), or a plain `Map` | `get`, `set` and `delete` |

So a real database, such as SQLite or Redis, can be a store in about 10 lines. Caches only ever hold encrypted records, and an old or damaged entry is never used. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for each, and a check to run on yours.

[examples/sock-drawer.mjs](examples/sock-drawer.mjs) is the whole thing.

## What you can import

| From | What |
| --- | --- |
| `worlds-worst-database` | `LocalBackend`, `PieceConnector`, `Raid`, `checkFormat`, `checkStore`, `checkCache`, `openVault`, `WwdbError` |
| `…/formats` | `chess`, `cards`, `pixels`, `meetings`, `playlist`, `quiz`, `go`, `espresso`, `slides`, `folders`, `chores`, `rewards`, `scripts` |
| `…/stores/memory`, `web`, `folder` | Places to keep a database |
| `…/caches/small`, `web` | Faster copies, still encrypted |
| `…/connectors/trello`, `sheets`, `calendar`, `forms`, `slides`, `drive`, `todoist`, `github` | Databases in a real account. **Only tested on simulators so far** |
| `…/auth/google`, `…/auth/trello` | Browser login for Trello and the Google connectors. Todoist and GitHub take a token you paste |
| `…/simulators` | Pretend platforms, so you can try a connector without an account |
| `…/contract` | The tests every platform connector has to pass |

Every database has the same methods: `connect`, `put`, `get`, `list`, `delete`, `erase` and `lock`. See [docs/CONNECTORS.md](docs/CONNECTORS.md), which also explains how to put your disguise on a real platform.

It is plain JavaScript with no build step. The formats need `chess.js`, so a browser page needs a bundler or an import map for them.

## What works today

- **Practice mode:** all thirteen formats, on simulators written from each platform's documentation.
- **Real accounts:** the connections are written, but no record has been saved on a real platform yet. Expect surprises.
- **Lichess, Online-Go, Visualizer and Habitica** haven't been asked whether they mind. Their connectors are in this repo but not in the package. Please don't point them at the real sites. Lichess and Online-Go can also be ticked in the app when you run it yourself, so stay in practice mode there.
- **Google Drive** is the least certain. Its rules forbid getting around storage limits, and nobody has checked that it keeps the dates WWDB gives a folder.
- **YouTube** is paused, because its terms look risky for this. It works in practice mode only.

WWDB isn't connected to or endorsed by any of these platforms. Using a connector on a real account could get that account limited, so read [docs/COSTS.md](docs/COSTS.md) and the connector's own README first.

## Run the whole thing

```bash
git clone https://github.com/itsraghul/wwdb.git
cd wwdb
npm install
npm start
```

The site is then at http://localhost:5175 and the app at http://localhost:5175/app.html, in practice mode. `npm test` runs every test, and `npm run build` makes the public site in `dist/`.

| Path | Contents |
| --- | --- |
| `src/` | Formats, encryption, RAID and the shared save logic |
| `apps/` | The site, the app and one folder per platform |
| `sim/` | Simulated platforms |
| `examples/` | Two small programs to start from |
| `docs/` | [Decisions](docs/DECISIONS.md), [spec](docs/SPEC.md), [research](docs/REPORT.md), [roadmap](docs/ROADMAP.md) and notes on each platform's API |

## Contributing

New formats, stores, caches and platforms are very welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it is short, and says what each one has to promise.

## Licence

[MIT](LICENSE). Made by [Raghul](https://itsraghul.in).
