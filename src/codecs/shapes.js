// Bytes <-> the worst corporate deck ever made: slides of clip-art shapes in web-safe colours, none of them lined up.
// Every shape holds two bytes: 5 bits in its type, 5 in its fill colour, and 3 each in how far it sits to the right of
// and below where it should.
//
// A slide is a grid of 24 cells, filled row by row. The cell a shape is in gives its turn, so the order that shapes
// are listed or stacked in means nothing. Neither does their size. The first shape is the length, the last is a
// checksum. An odd byte is followed by a zero. Changing any of this breaks every record already saved.
export const SIZE = { width: 70, height: 50 }; // points, like every position here. A slide is 720 by 405
export const PER_SLIDE = 24, MAX_BYTES = 0xffff;
const COLUMNS = 6, WIDE = 118, HIGH = 98, MARGIN = 6, STEP = 6;
// Google may round a position or a colour, so a near miss counts. Anything further off is refused.
const SLACK = 1, FADED = 3;
const TYPES = [
  'RECTANGLE', 'ROUND_RECTANGLE', 'ELLIPSE', 'TRIANGLE', 'RIGHT_TRIANGLE', 'PARALLELOGRAM', 'TRAPEZOID', 'DIAMOND',
  'PENTAGON', 'HEXAGON', 'OCTAGON', 'PLUS', 'CAN', 'CUBE', 'DONUT', 'NO_SMOKING',
  'HEART', 'LIGHTNING_BOLT', 'SUN', 'MOON', 'CLOUD', 'SMILEY_FACE', 'STAR_5', 'STAR_24',
  'RIGHT_ARROW', 'LEFT_RIGHT_ARROW', 'UP_ARROW', 'QUAD_ARROW', 'CHEVRON', 'HOME_PLATE', 'RIBBON_2', 'WAVE',
];
// Channels are multiples of 51, so no rounding can turn one colour into another.
const FILLS = [
  '#ff0000', '#ff6600', '#ff9900', '#ffcc00', '#ffff00', '#ccff00', '#99ff00', '#66ff00',
  '#00ff00', '#00cc66', '#009900', '#006600', '#00ffcc', '#00ffff', '#0099cc', '#0066ff',
  '#0000ff', '#000099', '#6600ff', '#9900ff', '#cc00ff', '#ff00ff', '#ff0099', '#ff0066',
  '#cc0033', '#990000', '#663300', '#996633', '#cc9966', '#ff9999', '#ccccff', '#66cccc',
];

// CRC-16/CCITT. Catches a changed or swapped shape, or slides in another order, before the encryption does.
function checksum(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? crc << 1 ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc;
}
const pair = n => [n >> 8, n & 255];

// Returns one list of shapes per slide, each shape { type, fill, x, y }.
export function encode(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error(`One deck holds up to ${MAX_BYTES} bytes`);
  const body = [...pair(bytes.length), ...bytes, ...(bytes.length % 2 ? [0] : [])], all = [...body, ...pair(checksum(body))], slides = [];
  for (let i = 0; i < all.length / 2; i++) {
    const bits = all[i * 2] << 8 | all[i * 2 + 1], cell = i % PER_SLIDE;
    if (!cell) slides.push([]);
    slides.at(-1).push({
      type: TYPES[bits >> 11], fill: FILLS[bits >> 6 & 31],
      x: MARGIN + cell % COLUMNS * WIDE + (bits >> 3 & 7) * STEP, y: MARGIN + Math.floor(cell / COLUMNS) * HIGH + (bits & 7) * STEP,
    });
  }
  return slides;
}

// `slides` have to be in order, but the shapes on each may come in any order.
export function decode(slides) {
  if (!Array.isArray(slides) || !slides.length) throw new Error('This deck has no slides');
  const all = slides.flatMap((shapes, n) => {
    const cells = [];
    for (const shape of shapes) {
      const wrong = what => { throw new Error(`A shape on slide ${n + 1} ${what}`); };
      const type = TYPES.indexOf(shape.type), fill = fillOf(shape.fill);
      const [column, right] = place(shape.x, WIDE), [row, down] = place(shape.y, HIGH), cell = row * COLUMNS + column;
      if (type < 0 || fill < 0) wrong('has a type or colour that is not ours');
      if (right === null || down === null || column >= COLUMNS || cell >= PER_SLIDE) wrong('was moved');
      if (cells[cell]) wrong('is where another one is');
      cells[cell] = pair(type << 11 | fill << 6 | right << 3 | down);
    }
    // Only the last slide may have room left, and only at its end.
    if (!shapes.length || cells.length !== shapes.length || (n < slides.length - 1 && shapes.length < PER_SLIDE)) throw new Error(`Slide ${n + 1} is missing a shape`);
    return cells.flat();
  });
  const body = all.slice(0, -2), length = body[0] * 256 + body[1];
  if (body.length < 2 || checksum(body) !== all.at(-2) * 256 + all.at(-1)) throw new Error('This deck was changed');
  if (body.length !== 2 + length + length % 2 || (length % 2 && body.at(-1))) throw new Error('This deck has the wrong length');
  return Uint8Array.from(body.slice(2, 2 + length));
}

// Which column or row a position is in, and how many steps past its start, or null if it is between two steps.
function place(at, size) {
  if (!Number.isFinite(at) || at < MARGIN - SLACK) return [0, null];
  const cell = Math.floor((at - MARGIN + SLACK) / size), past = at - MARGIN - cell * size, step = Math.round(past / STEP);
  return [cell, step <= 7 && Math.abs(past - step * STEP) <= SLACK ? step : null];
}
const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const fillOf = fill => {
  if (!/^#[0-9a-f]{6}$/.test(fill)) return -1;
  const wanted = channels(fill);
  return FILLS.findIndex(f => channels(f).every((c, i) => Math.abs(c - wanted[i]) <= FADED));
};

// True for a shape that looks like one of these, wherever it is.
export const isOurs = ({ type, fill }) => TYPES.includes(type) && fillOf(fill) >= 0;
