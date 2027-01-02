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
import { slidesSim } from './slides.js';
import { driveSim } from './drive.js';
import { todoistSim } from './todoist.js';
import { habiticaSim } from './habitica.js';
import { githubSim } from './github.js';

// Two platforms can share an address: Sheets and Drive both make files at Drive's. So matches() also gets the request.
// Forms, Slides and Drive come before Sheets, which answers every other Drive address.
const MAKERS = {
  lichess: lichessSim, forms: formsSim, slides: slidesSim, drive: driveSim, sheets: sheetsSim, trello: trelloSim, calendar: calendarSim, youtube: youtubeSim,
  ogs: ogsSim, visualizer: visualizerSim, todoist: todoistSim, habitica: habiticaSim, github: githubSim,
};

//   state     what save() returned earlier. Platforms missing from it start fresh
//   latency   how long each request takes, in milliseconds
export function createWorld({ clock = realClock, state, latency } = {}) {
  const pace = latency === undefined ? clock : { ...clock, sleep: () => clock.sleep(latency) }; // simulators only sleep to answer slowly
  const saved = structuredClone(state ?? {});
  const sims = Object.fromEntries(Object.entries(MAKERS).map(([name, make]) => [name, make({ clock: pace, state: saved[name] })]));
  return {
    sims, clock,
    async fetch(url, options) {
      const sim = Object.values(sims).find(s => s.matches(url, options));
      if (!sim) throw new Error(`No simulator serves ${String(url).split('?')[0]}`);
      return sim.fetch(url, options);
    },
    save: () => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sims).map(([name, sim]) => [name, sim.state])))),
  };
}
