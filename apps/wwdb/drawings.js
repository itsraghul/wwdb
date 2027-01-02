// Draws each format. Every function takes what a codec or connector returned and gives back an element.
import { Chess } from 'chess.js';
import { cardName } from '../../src/codecs/deck.js';
import { positions, SIZE } from '../../src/codecs/go.js';
import { SIZE as SHAPE } from '../../src/codecs/shapes.js';
import { el, plural } from './dom.js';

const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const HUES = ['#c9301b', '#0a6b65', '#4a3fb5', '#8f3d09', '#17131f', '#b0246b', '#2a62a8', '#4d6b16'];
const MEETINGS = ['Pre-meeting', 'Sync about sync', 'Quick chat', 'Alignment', 'Circle back', 'Standup, sitting', 'Budget vibes', 'No agenda'];
const MOST = { decks: 4, meetings: 70, videos: 100, games: 30, questions: 20, slides: 3, rows: 100, files: 480 }; // long records are cut short on screen
const more = (n, words) => n > 0 && el('p', { class: 'more' }, `And ${plural(n, words)} more.`);

// Every position of a game, worked out once so the slider stays quick.
function replay(moves) {
  const g = new Chess(), look = last => ({ squares: g.board().flat(), last });
  return [look(null), ...moves.map(m => look(g.move(m)))];
}
function chess(games) {
  const board = el('div', { class: 'board', role: 'img' }), text = el('p', { class: 'san' });
  const slider = el('input', { type: 'range', min: 0, 'aria-label': 'Move number' });
  let positions;
  const draw = () => {
    const { squares, last } = positions[slider.value];
    board.replaceChildren(...squares.map((p, i) => {
      const x = i % 8, y = i >> 3, name = 'abcdefgh'[x] + (8 - y);
      const kinds = [(x + y) % 2 && 'dark', p?.color === 'w' && 'white', last && (last.from === name || last.to === name) && 'hot'];
      return el('i', { class: kinds.filter(Boolean).join(' ') }, p ? GLYPHS[p.type] + '\uFE0E' : '');
    }));
    text.textContent = last ? `Move ${slider.value} of ${positions.length - 1}: ${last.san}` : 'Drag to replay the game';
    board.setAttribute('aria-label', `Chess position. ${text.textContent}`);
    slider.setAttribute('aria-valuetext', text.textContent);
  };
  const show = i => { positions = replay(games[i]); slider.max = positions.length - 1; slider.value = slider.max; draw(); };
  slider.addEventListener('input', draw);
  const pick = games.length > 1 && el('label', { class: 'inline' }, 'Game ',
    el('select', { onchange: e => show(e.target.value) }, games.slice(0, MOST.games).map((_, i) => el('option', { value: i }, `${i + 1} of ${games.length}`))));
  show(0);
  return el('div', {}, board, slider, text, pick);
}

function go(moves) {
  const all = positions(moves), text = el('p', { class: 'san' }), board = el('div', { class: 'goban', role: 'img' });
  const slider = el('input', { type: 'range', min: 0, max: moves.length, 'aria-label': 'Move number' });
  const draw = () => {
    const { stones, last } = all[slider.value];
    board.replaceChildren(...stones.map((s, p) => el('i', { class: [s === 'B' ? 'black' : s === 'W' && 'white', p === last && 'hot'].filter(Boolean).join(' ') })));
    // Go players skip the letter I and count rows from the bottom.
    text.textContent = last === null ? 'Drag to replay the game' : `Move ${slider.value} of ${moves.length}: ${moves[slider.value - 1][0] === 'B' ? 'Black' : 'White'} ${'ABCDEFGHJKLMNOPQRST'[last % SIZE]}${SIZE - Math.floor(last / SIZE)}`;
    board.setAttribute('aria-label', `Go position. ${text.textContent}`);
    slider.setAttribute('aria-valuetext', text.textContent);
  };
  slider.value = moves.length;
  slider.addEventListener('input', draw);
  draw();
  return el('div', {}, board, slider, text);
}

// videos: [{ id, title }]
function playlist(videos) {
  const shown = videos.slice(0, MOST.videos);
  return el('div', {}, el('ol', { class: 'playlist', tabindex: 0, 'aria-label': 'Playlist' }, shown.map(({ title }, i) => {
    const hue = HUES[[...title.split(':')[0]].reduce((n, c) => n + c.charCodeAt(0), 0) % 8];
    return el('li', {}, el('span', {}, String(i + 1)), el('i', { 'aria-hidden': 'true', css: { background: hue } }, '▶\uFE0E'), el('b', {}, title));
  })), more(videos.length - shown.length, ['video', 'videos']));
}

function calendar(starts) {
  const days = [...starts].map(s => new Date(s)).sort((a, b) => a - b), shown = days.slice(0, MOST.meetings);
  const blanks = shown.length ? (shown[0].getUTCDay() + 6) % 7 : 0;
  return el('div', {}, el('div', { class: 'calendar' },
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => el('div', { class: 'head' }, d)),
    Array.from({ length: blanks }, () => el('div')),
    shown.map((d, i) => el('div', {}, el('small', {}, String(d.getUTCDate())),
      el('p', {}, d.toISOString().slice(11, 16), el('span', {}, MEETINGS[i * 5 % 8]))))),
  more(days.length - shown.length, ['meeting', 'meetings']));
}

const pixels = ({ cells, columns }) => el('div', { class: 'pixels', role: 'img', 'aria-label': `Pixel art, ${plural(cells.length, ['cell', 'cells'])}`, css: { '--columns': columns } },
  cells.map(c => el('i', { css: { background: `rgb(${c.join()})` } })));

function cards(decks) {
  const shown = decks.slice(0, MOST.decks);
  return el('div', {}, shown.map((deck, i) => el('div', { class: 'deck', role: 'img', 'aria-label': `Deck ${i + 1}: ${deck.map(cardName).join(' ')}` },
    deck.map(c => { const name = cardName(c), suit = name.slice(-1); return el('span', { class: '♥♦'.includes(suit) ? 'red' : '' }, name.slice(0, -1), el('br'), suit + '\uFE0E'); }))),
  more(decks.length - shown.length, ['deck', 'decks']));
}

function quiz(questions) {
  const shown = questions.slice(0, MOST.questions);
  return el('div', {}, el('ol', { class: 'quiz', tabindex: 0, 'aria-label': 'Quiz' }, shown.map(({ title, options, correct }) => el('li', {}, el('b', {}, title),
    el('ul', {}, options.map(o => el('li', { class: correct.includes(o) ? 'right' : '' }, el('i', { 'aria-hidden': 'true' }, correct.includes(o) ? '☑\uFE0E ' : '☐\uFE0E '), o, correct.includes(o) && el('small', {}, ' correct'))))))),
  more(questions.length - shown.length, ['question', 'questions']));
}

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, props, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};
function espresso({ elapsed, pressure, flow }) {
  const W = 560, H = 220, TOP = 10, end = elapsed.at(-1) || 1; // both curves share one scale, 0 to 10
  const line = (values, colour) => svg('polyline', { fill: 'none', stroke: colour, 'stroke-width': 3, 'stroke-linejoin': 'round', points: values.map((v, i) => `${(elapsed[i] / end * W).toFixed(1)},${(H - v / TOP * H).toFixed(1)}`).join(' ') });
  return el('div', {}, svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': `Espresso shot, ${end} seconds` }, line(pressure, HUES[1]), line(flow, HUES[0])),
    el('p', { class: 'more' }, `${end} seconds. The upper line is pressure in bar, the lower one is flow in ml a second.`));
}

// Google's shapes, redrawn by hand in a box of 70 by 50.
const OVAL = 'M0 25a35 25 0 0 1 70 0a35 25 0 0 1-70 0z';
const SHAPES = {
  RECTANGLE: 'M0 0h70v50H0z', ROUND_RECTANGLE: 'M8 0h54a8 8 0 0 1 8 8v34a8 8 0 0 1-8 8H8a8 8 0 0 1-8-8V8a8 8 0 0 1 8-8z', ELLIPSE: OVAL, TRIANGLE: 'M35 0 70 50H0z',
  RIGHT_TRIANGLE: 'M0 0 70 50H0z', PARALLELOGRAM: 'M13 0h57L57 50H0z', TRAPEZOID: 'M13 0h44l13 50H0z', DIAMOND: 'M35 0 70 25 35 50 0 25z',
  PENTAGON: 'M35 0 70 19 57 50H13L0 19z', HEXAGON: 'M13 0h44l13 25-13 25H13L0 25z', OCTAGON: 'M15 0h40l15 15v20L55 50H15L0 35V15z', PLUS: 'M13 0h44v13h13v24H57v13H13V37H0V13h13z',
  CAN: 'M0 7a35 7 0 0 1 70 0v36a35 7 0 0 1-70 0zM70 7a35 7 0 0 1-70 0', CUBE: 'M0 12 12 0h58v38L58 50H0zM0 12h58v38M58 12 70 0',
  DONUT: `${OVAL}M14 25a21 12 0 0 0 42 0a21 12 0 0 0-42 0z`, NO_SMOKING: `${OVAL}M14 25a21 12 0 0 0 42 0a21 12 0 0 0-42 0zM20 14l6-3 24 25-6 3z`,
  HEART: 'M35 12C38-6 70-2 70 16c0 14-22 24-35 34C22 40 0 30 0 16 0-2 32-6 35 12z', LIGHTNING_BOLT: 'M27 0 0 13l20 10-8 4 18 9-6 4 46 10-30-17 8-4-18-13 6-3z',
  SUN: 'M18 25a17 12 0 0 1 34 0a17 12 0 0 1-34 0zM35 0l5 9H30zM35 50l-5-9h10zM0 25l12-4v8zM70 25l-12 4v-8zM10 7l12 5-6 5zM60 7l-6 10-6-5zM10 43l6-10 6 5zM60 43l-12-5 6-5z',
  MOON: 'M50 0C10 0 10 50 50 50 32 38 32 12 50 0z', CLOUD: 'M14 46C-4 46-4 23 12 23 10 6 30 0 38 10 50 2 62 12 58 23 74 25 74 46 56 46z',
  SMILEY_FACE: `${OVAL}M20 17a4 3 0 1 0 8 0a4 3 0 1 0-8 0zM42 17a4 3 0 1 0 8 0a4 3 0 1 0-8 0zM18 31Q35 48 52 31z`, STAR_5: 'M35 0l8 19h27L48 31l9 19-22-12-22 12 9-19L0 19h27z',
  STAR_24: `M${Array.from({ length: 48 }, (_, i) => { const r = i % 2 ? 0.8 : 1, a = i * Math.PI / 24; return `${(35 + 35 * r * Math.cos(a)).toFixed(1)} ${(25 + 25 * r * Math.sin(a)).toFixed(1)}`; }).join('L')}z`,
  RIGHT_ARROW: 'M0 13h45V0l25 25-25 25V37H0z', LEFT_RIGHT_ARROW: 'M0 25 20 0v13h30V0l20 25-20 25V37H20v13z', UP_ARROW: 'M35 0 70 25H52v25H18V25H0z',
  QUAD_ARROW: 'M35 0l10 10h-5v10h16v-5l14 10-14 10v-5H40v10h5L35 50 25 40h5V30H14v5L0 25l14-10v5h16V10h-5z', CHEVRON: 'M0 0h45l25 25-25 25H0l25-25z', HOME_PLATE: 'M0 0h45l25 25-25 25H0z',
  RIBBON_2: 'M0 10h15V0h40v10h15l-8 17 8 17H48v-8H22v8H0l8-17z', WAVE: 'M0 8C23-6 47 22 70 8v34C47 56 23 28 0 42z',
};
const HOLES = ['DONUT', 'NO_SMOKING', 'SMILEY_FACE'];
function slides(deck) {
  const shown = deck.slice(0, MOST.slides);
  return el('div', { class: 'deckslides' }, shown.map((shapes, n) => svg('svg', { viewBox: '0 0 720 405', width: '100%', role: 'img', 'aria-label': `Slide ${n + 1} of ${deck.length}, ${plural(shapes.length, ['shape', 'shapes'])}` },
    ...shapes.map(s => svg('path', { d: SHAPES[s.type] ?? SHAPES.RECTANGLE, fill: s.fill, 'fill-rule': HOLES.includes(s.type) ? 'evenodd' : 'nonzero', stroke: '#17131f', 'stroke-width': 1.5, transform: `translate(${s.x} ${s.y}) scale(${SHAPE.width / 70} ${SHAPE.height / 50})` })))),
  more(deck.length - shown.length, ['slide', 'slides']));
}

// Rows of anything that has words on the left and the part that holds the data on the right.
function listing(kind, name, all, row, words, most = MOST.rows) {
  const shown = all.slice(0, most);
  return el('div', {}, el('ol', { class: `listing ${kind}`, tabindex: 0, 'aria-label': name }, shown.map(x => el('li', {}, row(x)))), more(all.length - shown.length, words));
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = iso => `${Number(iso.slice(8, 10))} ${MONTHS[iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const folders = all => listing('folders', 'Folder', all, f => [el('b', {}, f.name), el('span', {}, `Made ${day(f.created)}, ${f.created.slice(11, 19)}`), el('span', {}, `Changed ${day(f.modified)}, ${f.modified.slice(11, 19)}`)], ['folder', 'folders']);
const URGENCY = ['', 'Whenever', 'Soon', 'Urgent', 'Extremely urgent']; // 4 is the most urgent in Todoist's API
const chores = all => listing('chores', 'Chores', all, c => [el('b', {}, c.content), el('span', {}, `${day(c.due)}, ${c.due.slice(11, 16)}`), el('span', { class: `p${c.priority}` }, URGENCY[c.priority])], ['chore', 'chores']);
const rewards = all => listing('rewards', 'Rewards', all, r => [el('b', {}, r.text), el('span', {}, `${r.price.toLocaleString('en-US')} gold`)], ['reward', 'rewards']);
const scripts = all => listing('scripts', 'Files', all, f => [el('span', { class: f.mode === '100755' ? 'runs' : '' }, f.mode === '100755' ? '-rwxr-xr-x' : '-rw-r--r--'), ` ${f.path}`], ['file', 'files'], MOST.files);

const FORMATS = { chess, playlist, calendar, pixels, cards, go, quiz, espresso, slides, folders, chores, rewards, scripts };
export const draw = (format, data) => FORMATS[format](data);

// Pieces laid face down while a save is running. They are turned over once the platform has confirmed them.
export function faceDown(piece) {
  const PAGE = 52, slots = Array.from({ length: PAGE }, () => el('i')), text = el('p', { class: 'more' });
  return {
    node: el('div', { 'aria-hidden': 'true' }, el('div', { class: 'slots' }, slots), text),
    update({ done, total }) {
      const page = Math.floor(Math.max(0, done - 1) / PAGE), size = Math.min(PAGE, total - page * PAGE);
      slots.forEach((s, i) => { s.hidden = i >= size; s.className = i < done - page * PAGE ? 'down' : ''; });
      text.textContent = `Face down until the platform confirms them. ${done} of ${plural(total, piece)}.`;
    },
  };
}
