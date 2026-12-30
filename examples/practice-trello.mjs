// Saves a customer as shuffled cards on a simulated Trello. No account, and nothing leaves this computer.
// Run it with `node examples/practice-trello.mjs`.
import { TrelloBackend } from 'worlds-worst-database/connectors/trello';
import { cardName } from 'worlds-worst-database/formats';
import { createWorld, virtualClock } from 'worlds-worst-database/simulators';

const { sims: { trello }, clock } = createWorld({ clock: virtualClock() }); // a clock that skips the waiting
const started = clock.now();
const db = new TrelloBackend({
  getToken: () => ({ key: 'sim-key', token: trello.token }),
  fetch: trello.fetch, now: clock.now, wait: clock.sleep,
});
await db.connect('make up your own passphrase');
const { decks } = await db.put('cus_001', { name: 'Asha', plan: 'pro' });

console.log(`One customer is now ${decks.length} shuffled decks. The first one starts:`, decks[0].slice(0, 8).map(cardName).join(' '));
console.log('Read back:', await db.get('cus_001'));
console.log(`On this simulator that took ${trello.log.length} requests and ${Math.round((clock.now() - started) / 1000)} pretend seconds.`);
