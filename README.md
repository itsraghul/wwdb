# World's Worst Database

A key-value database that encrypts your records and hides them in chess games, shuffled cards, pixel art, 3 a.m. meetings and worse. Use the terrible formats that come with it, or invent your own.

**[Try it in your browser](https://worlds-worst-database.pages.dev)**. No account needed.

It is a joke that takes its job seriously: records are encrypted with your passphrase, and a damaged record gives an error, never a wrong value. Still, use made-up data only, and nothing you'd miss.

## Make your own

You need Node 20 or newer.

```bash
npm install github:itsraghul/wwdb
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

`LocalBackend` keeps everything in memory unless you give it a `store`, which is any object with `get()` and `set(list)`. In a browser:

```js
const store = {
  get: () => JSON.parse(localStorage.getItem('socks') ?? '[]'),
  set: list => localStorage.setItem('socks', JSON.stringify(list)),
};
```

[examples/sock-drawer.mjs](examples/sock-drawer.mjs) is the whole thing, saved to a file.

## What you can import

| From | What |
| --- | --- |
| `worlds-worst-database` | `LocalBackend`, `checkFormat`, `PieceConnector`, `Raid`, `openVault`, `WwdbError` |
| `…/formats` | `chess`, `cards`, `pixels`, `meetings`, `playlist`, `quiz`, `go`, `espresso` |
| `…/connectors/trello`, `sheets`, `calendar`, `forms` | Databases in a real account. **Only tested on simulators so far** |
| `…/auth/google`, `…/auth/trello` | Browser login for those connectors |
| `…/simulators` | Pretend platforms, so you can try a connector without an account |
| `…/contract` | The tests every platform connector has to pass |

Every database has the same methods: `connect`, `put`, `get`, `list`, `delete`, `erase` and `lock`. See [docs/CONNECTORS.md](docs/CONNECTORS.md), which also explains how to put your disguise on a real platform.

It is plain JavaScript with no build step. The formats need `chess.js`, so a browser page needs a bundler or an import map for them.

## What works today

- **Practice mode:** all eight formats, on simulators written from each platform's documentation.
- **Real accounts:** the connections are written, but no record has been saved on a real platform yet. Expect surprises.
- **Lichess, Online-Go and Visualizer** haven't been asked whether they mind. Their connectors are in this repo but not in the package. Please don't point them at the real sites. Lichess and Online-Go can also be ticked in the app when you run it yourself, so stay in practice mode there.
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

New disguises are very welcome. A good one hides data in something native, such as order, time, colour or moves, and never in a text box.

- Run `npm test`, and add a test for what you changed.
- Don't change what an existing format produces. It would break every record already saved in it.
- Build new platforms against a simulator first, stay far below their limits, and ask before burdening a volunteer-run site.
- Never put real customer data, tokens or passphrases in an issue or a test.

## Licence

[MIT](LICENSE). Made by [Raghul](https://itsraghul.in).
