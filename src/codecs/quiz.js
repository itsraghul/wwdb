// Bytes <-> a quiz. One question per byte: eight possible answers, one per bit, and "None of the
// above", which is the right answer when the byte is zero. So every question has a right answer,
// because Google may refuse one without.
//
// Titles, options and points depend only on a question's position, never on the data. The number
// in the title shows if a question was moved or removed, and the points mark the last one.
export const NONE = 'None of the above';
const POINTS = 1, LAST_POINTS = 5;
// Decoration. Changing any of it breaks every record already saved.
const QUESTIONS = [
  ['Which of these belong in a database?', ['Customers', 'Chess moves', 'Regret', 'Pixel art', 'Soup', 'Playlists', 'Meetings', 'A deck of cards']],
  ['Which of these have you blamed for lost data?', ['The intern', 'The cloud', 'Mercury', 'A cat', 'DNS', 'The weather', 'Fridays', 'Yourself']],
  ['Which of these count as a backup?', ['A screenshot', 'A good memory', 'A second tab', 'Hope', 'A printout', 'The bin', 'A sticky note', 'A quiz']],
  ['Which of these are acceptable column names?', ['data', 'data2', 'final', 'new_final', 'temp', 'misc', 'asdf', 'do_not_use']],
  ['Which of these scale?', ['Fish', 'Mountains', 'Spreadsheets', 'Kettles', 'Ladders', 'Dragons', 'Pianos', 'Complaints']],
  ['Which of these are signs of a slow query?', ['Fans', 'Sighing', 'A sunset', 'New hobbies', 'A long lunch', 'Cobwebs', 'Retirement', 'Silence']],
  ['Which of these would you store in a quiz?', ['Answers', 'Secrets', 'Leftovers', 'Invoices', 'A sofa', 'Time', 'Opinions', 'Everything']],
];

const question = (i, last) => {
  const [text, options] = QUESTIONS[i % QUESTIONS.length];
  return { title: `${i + 1}. ${text}`, options: [...options, NONE], points: last ? LAST_POINTS : POINTS };
};
const same = (a, b) => a?.length === b.length && b.every((x, i) => x === a[i]);

// Returns [{ title, options, points, correct }], where `correct` lists the right options.
export function encode(bytes) {
  return Array.from(bytes, (byte, i) => {
    const q = question(i, i === bytes.length - 1), right = q.options.slice(0, 8).filter((_, bit) => byte >> (7 - bit) & 1);
    return { ...q, correct: right.length ? right : [NONE] };
  });
}

// No questions means no bytes, so whoever saved a record must also know its size.
// `correct` may be in any order. Everything else must be exactly what encode() made.
export function decode(quiz) {
  return Uint8Array.from(quiz, ({ title, options, points, correct }, i) => {
    const q = question(i, i === quiz.length - 1), wrong = what => { throw new Error(`Question ${i + 1} ${what}`); };
    if (title !== q.title || !same(options, q.options)) wrong('is missing, was moved or was edited');
    if (points !== q.points) wrong('has the wrong points, so the quiz may have lost its end');
    if (!correct?.length || new Set(correct).size < correct.length || !correct.every(c => q.options.includes(c))) wrong('has no clear answer');
    if (correct.includes(NONE)) return correct.length === 1 ? 0 : wrong('contradicts itself');
    return correct.reduce((byte, c) => byte | 128 >> q.options.indexOf(c), 0);
  });
}

// True for a question that this file wrote, even if someone changed its title or its options, but not both.
const TITLES = new Set(QUESTIONS.map(([text]) => text));
export const isOurs = ({ title = '', options = [] }) => TITLES.has(title.replace(/^\d+\. /, '')) || QUESTIONS.some(([, ours]) => same(options, [...ours, NONE]));
