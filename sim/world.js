// Every platform behind one fetch, for tests and for practice mode.
import { realClock } from './kit.js';
import { lichessSim } from './lichess.js';
import { formsSim } from './forms.js';
import { sheetsSim } from './sheets.js';
import { trelloSim } from './trello.js';
import { calendarSim } from './calendar.js';
import { youtubeSim } from './youtube.js';
import { visualizerSim } from './visualizer.js';
import { ogsSim } from './ogs.js';

// Forms comes before Sheets, which answers every other Drive address.
const MAKERS = { lichess: lichessSim, forms: formsSim, sheets: sheetsSim, trello: trelloSim, calendar: calendarSim, youtube: youtubeSim, ogs: ogsSim, visualizer: visualizerSim };

//   state     what save() returned earlier. Platforms missing from it start fresh
//   latency   how long each request takes, in milliseconds
export function createWorld({ clock = realClock, state, latency } = {}) {
  const pace = latency === undefined ? clock : { ...clock, sleep: () => clock.sleep(latency) }; // simulators only sleep to answer slowly
  const saved = structuredClone(state ?? {});
  const sims = Object.fromEntries(Object.entries(MAKERS).map(([name, make]) => [name, make({ clock: pace, state: saved[name] })]));
  return {
    sims, clock,
    async fetch(url, options) {
      const sim = Object.values(sims).find(s => s.matches(url));
      if (!sim) throw new Error(`No simulator serves ${String(url).split('?')[0]}`);
      return sim.fetch(url, options);
    },
    save: () => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sims).map(([name, sim]) => [name, sim.state])))),
  };
}
