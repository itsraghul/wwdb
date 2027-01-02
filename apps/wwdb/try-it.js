// The panel that needs no login: one sample record in every format, with the real codecs.
import * as chess from '../../src/codecs/chess.js';
import * as deck from '../../src/codecs/deck.js';
import * as calendar from '../../src/codecs/calendar.js';
import * as go from '../../src/codecs/go.js';
import * as setlist from '../../src/codecs/setlist.js';
import * as espresso from '../../src/codecs/espresso.js';
import * as quiz from '../../src/codecs/quiz.js';
import * as shapes from '../../src/codecs/shapes.js';
import * as dates from '../../src/codecs/dates.js';
import * as chores from '../../src/codecs/chores.js';
import * as gold from '../../src/codecs/gold.js';
import * as modes from '../../src/codecs/modes.js';
import { toPixels, fromPixels } from '../../src/codecs/pixels.js';
import { PRACTICE_VIDEOS } from '../../sim/practice-videos.js';
import { PLATFORMS } from './platforms.js';
import { draw } from './drawings.js';
import { el, plural } from './dom.js';

const FIRST_DAY = '2027-01-04';
const videoIds = PRACTICE_VIDEOS.rows.map(r => r[0]);
// Each: bytes -> what is drawn, and back again.
export const FORMATS = {
  chess: { title: 'Chess game', encode: chess.encode, decode: chess.decode, cost: g => `${plural(g.flat().length, ['move', 'moves'])} in ${plural(g.length, ['game', 'games'])}` },
  playlist: {
    title: 'Video playlist', encode: b => setlist.encode(b).map(n => ({ id: videoIds[n], title: PRACTICE_VIDEOS.title(videoIds[n]) })), decode: v => setlist.decode(v.map(x => videoIds.indexOf(x.id))),
    cost: v => `${plural(v.length, ['video', 'videos'])}, no repeats. These videos are made up`,
  },
  calendar: { title: 'Meeting calendar', encode: b => calendar.encode(b, FIRST_DAY), decode: s => calendar.decode(s, FIRST_DAY), cost: s => `${plural(s.length, ['meeting', 'meetings'])}, one a day` },
  pixels: { title: 'Spreadsheet pixel art', encode: toPixels, decode: p => fromPixels(p.cells), cost: p => `${plural(p.cells.length, ['cell', 'cells'])}, up to 3 bytes each` },
  quiz: { title: 'Impossible quiz', encode: quiz.encode, decode: quiz.decode, cost: q => `${plural(q.length, ['question', 'questions'])}, one byte each` },
  cards: { title: 'Shuffled card deck', encode: deck.encode, decode: deck.decode, cost: d => `${plural(d.length, ['deck', 'decks'])}, up to 28 bytes each` },
  go: { title: 'Go game', encode: go.encode, decode: go.decode, cost: m => `${plural(m.length, ['stone', 'stones'])} in one game` },
  espresso: { title: 'Espresso shot', encode: espresso.encode, decode: espresso.decode, cost: s => `${plural(s.elapsed.length, ['sample', 'samples'])}, ${s.elapsed.at(-1)} seconds of coffee` },
  slides: { title: 'Ugly slide deck', encode: shapes.encode, decode: shapes.decode, cost: d => `${plural(d.flat().length, ['shape', 'shapes'])} on ${plural(d.length, ['slide', 'slides'])}, two bytes each` },
  folders: { title: 'Folder of empty folders', encode: dates.encode, decode: dates.decode, cost: f => `${plural(f.length, ['empty folder', 'empty folders'])}, six bytes each` },
  chores: { title: 'To-do list', encode: chores.encode, decode: chores.decode, cost: c => `${plural(c.length, ['chore', 'chores'])}, three bytes each` },
  rewards: { title: 'Overpriced rewards', encode: gold.encode, decode: gold.decode, cost: r => `${plural(r.length, ['reward', 'rewards'])}, up to 6 bytes each` },
  scripts: { title: 'Empty scripts', encode: modes.encode, decode: modes.decode, cost: f => `${plural(f.length, ['empty file', 'empty files'])}, one bit each` },
};
export const SAMPLES = ['Raghul, pro plan, $25', 'Leo Park, free plan, $0', 'Mina Okafor, team plan, $199', 'Tomás Vega, pro plan, $25'];

export function startTryIt(input, button, grid) {
  const windows = {};
  for (const format of Object.keys(FORMATS)) {
    const { where } = PLATFORMS.find(p => p.format === format);
    const body = el('div', { class: 'body' }), out = el('p', { class: 'out' }), cost = el('small');
    grid.append(el('section', { class: `win try-${format}` }, el('header', {}, el('h3', {}, FORMATS[format].title), el('span', {}, where)), body, el('footer', {}, out, cost)));
    windows[format] = { body, out, cost };
  }
  const paint = format => {
    const f = FORMATS[format], w = windows[format];
    try {
      const data = f.encode(new TextEncoder().encode(input.value));
      w.body.replaceChildren(draw(format, data));
      w.out.textContent = `Reads back: ${new TextDecoder('utf-8', { fatal: true }).decode(f.decode(data)) || '(empty)'}`;
      w.cost.textContent = f.cost(data);
    } catch (e) { w.body.replaceChildren(); w.out.textContent = `Could not draw this one. ${e.message}`; w.cost.textContent = ''; }
  };
  let timer, next = 1;
  const all = () => {
    for (const format of Object.keys(FORMATS)) if (format !== 'chess') paint(format);
    clearTimeout(timer);
    timer = setTimeout(paint, 200, 'chess'); // working out chess moves is slow, so wait for a pause in typing
  };
  input.addEventListener('input', all);
  button.addEventListener('click', () => { input.value = SAMPLES[next++ % SAMPLES.length]; all(); });
  all();
}
