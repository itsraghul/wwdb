import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from '../world.js';
import { virtualClock } from '../kit.js';
import { LichessBackend } from '../../apps/lichess/src/lichess-backend.js';
import { SheetsBackend } from '../../apps/sheets/src/sheets-backend.js';

const NAMES = ['lichess', 'forms', 'slides', 'drive', 'sheets', 'trello', 'calendar', 'youtube', 'ogs', 'visualizer', 'todoist', 'habitica', 'github'];

test('one fetch reaches every platform and nothing else', async () => {
  const world = createWorld({ clock: virtualClock(), latency: 5 });
  assert.deepEqual(Object.keys(world.sims), NAMES);
  for (const sim of Object.values(world.sims)) {
    for (const address of sim.serves) assert.ok((await world.fetch(new URL('nothing-here', address))).status >= 400, address);
    assert.equal(sim.log.length, sim.serves.length, 'no other simulator answered');
  }
  assert.equal(world.clock.now(), virtualClock().now() + 5 * Object.values(world.sims).flatMap(s => s.serves).length);
  await assert.rejects(world.fetch('https://example.com/x?token=secret'), { message: 'No simulator serves https://example.com/x' });
  await assert.rejects(world.fetch('https://lichess.org.example.com/'), /No simulator/);
});

test('a snapshot is plain JSON and brings every platform back', async () => {
  const clock = virtualClock(), world = createWorld({ clock });
  const connect = async (world, Backend, name) => {
    const db = new Backend({ getToken: () => world.sims[name].token, fetch: world.fetch, wait: clock.sleep, now: clock.now });
    await db.connect('passphrase');
    return db;
  };
  await (await connect(world, LichessBackend, 'lichess')).put('k', 'chess');
  await (await connect(world, SheetsBackend, 'sheets')).put('k', 'pixels');
  const saved = world.save();
  assert.deepEqual(Object.keys(saved), NAMES);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);

  const again = createWorld({ clock, state: saved });
  assert.deepEqual(again.save(), saved);
  assert.equal(await (await connect(again, LichessBackend, 'lichess')).get('k'), 'chess');
  assert.equal(await (await connect(again, SheetsBackend, 'sheets')).get('k'), 'pixels');
  again.sims.sheets.state.files.length = 0;
  assert.equal(saved.sheets.files.length, 2, 'the snapshot is a copy');
});

test('all the Google connectors work side by side on one Drive', async () => {
  const clock = virtualClock(), world = createWorld({ clock }), open = {};
  for (const [id, file, name] of [['drive', 'drive', 'DriveBackend'], ['slides', 'slides', 'SlidesBackend'], ['forms', 'forms', 'FormsBackend'], ['sheets', 'sheets', 'SheetsBackend']]) {
    const { [name]: Backend } = await import(`../../apps/${file}/src/${file}-backend.js`);
    open[id] = new Backend({ getToken: () => world.sims[id].token, fetch: world.fetch, wait: clock.sleep, now: clock.now });
    await open[id].connect('passphrase');
    await open[id].put('k', id);
  }
  for (const [id, db] of Object.entries(open)) assert.equal(await db.get('k'), id);
  await open.drive.erase();
  for (const id of ['slides', 'forms', 'sheets']) assert.equal(await open[id].get('k'), id);
});
