// Every format in one shape, so any of them fits LocalBackend and checkFormat():
//   encode(bytes)  a disguise made of plain JSON
//   decode(it)     the same bytes, or an error if the pieces make no sense
//   maxBytes       the most one disguise holds, encryption included, where there is a limit
import * as chessCodec from './codecs/chess.js';
import * as deck from './codecs/deck.js';
import * as calendar from './codecs/calendar.js';
import * as goCodec from './codecs/go.js';
import * as setlist from './codecs/setlist.js';
import * as espressoCodec from './codecs/espresso.js';
import * as quizCodec from './codecs/quiz.js';
import * as shapes from './codecs/shapes.js';
import * as dates from './codecs/dates.js';
import * as choresCodec from './codecs/chores.js';
import * as gold from './codecs/gold.js';
import * as modes from './codecs/modes.js';
import { toPixels, fromPixels } from './codecs/pixels.js';

const FIRST_DAY = '2027-01-01'; // part of the format: other days would not read back
const two = ({ encode, decode }) => ({ encode, decode });

export const chess = two(chessCodec);         // games, each a list of moves such as 'e4'
export const cards = two(deck);               // decks, each the numbers 0 to 51 in some order. cardName() names them
export const pixels = { encode: toPixels, decode: ({ cells }) => fromPixels(cells) }; // { cells: [[r, g, b]], columns }
export const meetings = { encode: b => calendar.encode(b, FIRST_DAY), decode: s => calendar.decode(s, FIRST_DAY) }; // start times, one a day
export const playlist = { ...two(setlist), maxBytes: setlist.MAX_BYTES };   // numbers 0 to 255: positions in your own list of 256 videos
export const quiz = two(quizCodec);           // questions with their right answers
export const go = { ...two(goCodec), maxBytes: goCodec.MAX_BYTES };         // one game, moves such as 'Bpd'
export const espresso = { ...two(espressoCodec), maxBytes: espressoCodec.MAX_BYTES }; // { elapsed, pressure, flow }
export const slides = { ...two(shapes), maxBytes: shapes.MAX_BYTES };       // slides, each a list of { type, fill, x, y }
export const folders = two(dates);            // empty folders: { name, created, modified }
export const chores = { ...two(choresCodec), maxBytes: 0xffff };            // { content, due, priority }
export const rewards = two(gold);             // { text, price }
export const scripts = { ...two(modes), maxBytes: modes.MAX_BYTES };        // empty files: { path, mode }, marked as runnable or not
export { cardName } from './codecs/deck.js';
