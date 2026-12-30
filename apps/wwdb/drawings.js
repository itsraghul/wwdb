// Draws each format. Every function takes what a codec or connector returned and gives back an element.
import { Chess } from 'chess.js';
import { cardName } from '../../src/codecs/deck.js';
import { positions, SIZE } from '../../src/codecs/go.js';
import { el, plural } from './dom.js';

const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const HUES = ['#c9301b', '#0a6b65', '#4a3fb5', '#8f3d09', '#17131f', '#b0246b', '#2a62a8', '#4d6b16'];
const MEETINGS = ['Pre-meeting', 'Sync about sync', 'Quick chat', 'Alignment', 'Circle back', 'Standup, sitting', 'Budget vibes', 'No agenda'];
const MOST = { decks: 4, meetings: 70, videos: 100, games: 30, questions: 20 }; // long records are cut short on screen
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

const FORMATS = { chess, playlist, calendar, pixels, cards, go, quiz, espresso };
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
