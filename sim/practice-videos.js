// Made-up videos for practice mode and tests. None of these exist on YouTube, and they must never
// be used with a real account. Three ids per byte: the main video and two spares.
const SUBJECTS = ['Goats', 'Traffic cones', 'My uncle', 'Soup', 'Haunted lifts', 'Pigeons', 'Beige paint', 'A stapler', 'Moss', 'Extreme ironing', 'Wet socks', 'Tiny horses', 'Concrete', 'Old modems', 'One potato', 'Fog'];
const STYLES = ['10 hour loop', 'explained badly', 'speedrun', 'full documentary', 'but slower', 'reaction', 'ranked', 'live in concert', 'unboxing', 'for beginners', 'the musical', 'at 3 a.m.', 'gone wrong', 'with subtitles', 'part 7', 'deleted scenes'];
const id = (byte, spare) => `FAKE-${byte.toString(16).padStart(2, '0')}-vid${spare}`.slice(0, 11);

export const PRACTICE_VIDEOS = {
  version: 0,
  rows: Array.from({ length: 256 }, (_, b) => [0, 1, 2].map(s => id(b, s).slice(0, 10) + s)),
  title: videoId => { const b = parseInt(videoId.slice(5, 7), 16); return `${SUBJECTS[b >> 4]}: ${STYLES[b & 15]}`; },
};
