// Holds Lichess, written before the shared protocol, to the same promises. In its own file so it runs alongside.
import { contract } from './contract.js';
import { virtualClock } from '../sim/kit.js';
import { lichessSim } from '../sim/lichess.js';
import { LichessBackend } from '../apps/lichess/src/lichess-backend.js';

contract('Lichess', {
  sim: () => lichessSim({ clock: virtualClock() }), big: 300,
  make: (s, o) => new LichessBackend({ getToken: () => s.token, ...o }),
  ownStuff: s => structuredClone(s.state.studies.filter(x => !/^WWDB \d+$/.test(x.name))),
});
