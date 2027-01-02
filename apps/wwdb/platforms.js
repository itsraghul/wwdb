// Everything that differs between the platforms. Connectors load one by one,
// so a missing or broken one only switches off its own platform.
import { SCOPES } from '../../src/google-auth.js';
import { PRACTICE_VIDEOS } from '../../sim/practice-videos.js';

export const CONSENT = 'This is a joke database. Your account could be limited or suspended. Never store anything private or anything you can’t lose.';

// code        its letter in saved RAID pieces. Never change or reuse one
// load()      the connector, and the limits it sets for itself
// format      which drawing to use; drawn(result) picks its input out of what put() returned
// pieces(r)   how many pieces a save wrote, for the leaderboard
// group       platforms that share one login and are signed out together
// scope()     the Google permission to ask for
// options     extra connector options in practice mode
// pasted      what to say when the login ends, for platforms where the user pastes a token that WWDB can't end
// unavailable why real accounts can't be used yet
// caution     what to know before trying it with a real account
// legal       links a platform's rules say real mode must show: { terms, revoke }
// revoke      where to remove WWDB by hand if a sign-out isn't confirmed. null if there is no such page
// erased      what else to say after deleting everything
// leaves      introduces the links that a user must remove by hand
export const PLATFORMS = [
  {
    id: 'lichess', code: 'l', name: 'Lichess', format: 'chess', disguise: 'Chess games in a private study', where: 'Which move is played',
    piece: ['move', 'moves'], group: 'lichess',
    load: async () => { const m = await import('../lichess/src/lichess-backend.js'); return { Backend: m.LichessBackend, limits: m.LIMITS }; },
    drawn: r => r.games, pieces: r => r.games.flat().length,
    revoke: 'https://lichess.org/account/oauth/token',
    leaves: 'Lichess has no way for apps to delete a study, so remove the empty ones yourself:',
  },
  {
    id: 'trello', code: 't', name: 'Trello', format: 'cards', disguise: 'Shuffled decks on a board', where: 'The order of 52 cards',
    piece: ['card', 'cards'], group: 'trello',
    load: async () => { const m = await import('../trello/src/trello-backend.js'); return { Backend: m.TrelloBackend, limits: m.LIMITS }; },
    drawn: r => r.decks, pieces: r => r.decks.flat().length,
    practiceToken: token => ({ key: 'sim-key', token }),
    revoke: 'https://trello.com/my/account',
  },
  {
    id: 'sheets', code: 's', name: 'Google Sheets', format: 'pixels', disguise: 'Pixel art in a spreadsheet', where: 'The colour of each cell',
    piece: ['cell', 'cells'], group: 'google', scope: () => SCOPES.sheets,
    load: async () => { const m = await import('../sheets/src/sheets-backend.js'); return { Backend: m.SheetsBackend, limits: m.LIMITS }; },
    drawn: r => r.pixels, pieces: r => r.pixels.cells.length,
    erased: 'The spreadsheet is in your Drive bin.',
  },
  {
    id: 'forms', code: 'f', name: 'Google Forms', format: 'quiz', disguise: 'A quiz nobody can take', where: 'Which answers are marked correct',
    piece: ['question', 'questions'], group: 'google', scope: () => SCOPES.forms,
    load: async () => { const m = await import('../forms/src/forms-backend.js'); return { Backend: m.FormsBackend, limits: m.LIMITS }; },
    drawn: r => r.quiz, pieces: r => r.quiz.length,
    erased: 'The quizzes are in your Drive bin.',
  },
  {
    id: 'slides', code: 'p', name: 'Google Slides', format: 'slides', disguise: 'The worst slide deck ever presented', where: 'Each shape, its colour and its wonky place',
    piece: ['shape', 'shapes'], group: 'google', scope: () => SCOPES.slides,
    load: async () => { const m = await import('../slides/src/slides-backend.js'); return { Backend: m.SlidesBackend, limits: m.LIMITS }; },
    drawn: r => r.slides, pieces: r => r.slides.flat().length,
    erased: 'The presentations are in your Drive bin.',
  },
  {
    id: 'drive', code: 'd', name: 'Google Drive', format: 'folders', disguise: 'Folders full of empty folders', where: 'When each folder was made and changed',
    piece: ['folder', 'folders'], group: 'google', scope: () => SCOPES.drive,
    load: async () => { const m = await import('../drive/src/drive-backend.js'); return { Backend: m.DriveBackend, limits: m.LIMITS }; },
    drawn: r => r.folders, pieces: r => r.folders.length,
    caution: 'Google’s rules forbid getting around Drive’s storage limits, and hiding data in folder dates may look like that. WWDB can’t see files you put in its folders yourself, so they go to the bin with the folder.',
    erased: 'The folders are in your Drive bin.',
  },
  {
    id: 'calendar', code: 'c', name: 'Google Calendar', format: 'calendar', disguise: 'Odd meetings in their own calendar', where: 'What time each meeting starts',
    piece: ['meeting', 'meetings'], group: 'google', scope: () => SCOPES.calendar,
    load: async () => { const m = await import('../calendar/src/calendar-backend.js'); return { Backend: m.CalendarBackend, limits: m.LIMITS }; },
    drawn: r => r.starts, pieces: r => r.starts.length,
  },
  {
    id: 'youtube', code: 'y', name: 'YouTube', format: 'playlist', disguise: 'A strange private playlist', where: 'Which unused video comes next',
    piece: ['video', 'videos'], group: 'google', scope: () => SCOPES.youtube,
    load: async () => { const m = await import('../youtube/src/youtube-backend.js'); return { Backend: m.YouTubeBackend, limits: m.LIMITS }; },
    options: { alphabet: PRACTICE_VIDEOS, practice: true },
    drawn: r => r.videos, pieces: r => r.videos.length,
    unavailable: 'Paused for real accounts. YouTube’s terms look risky for this, and the real video list hasn’t been chosen.',
    legal: { terms: 'https://www.youtube.com/t/terms', revoke: 'https://myaccount.google.com/permissions' },
  },
  {
    id: 'ogs', code: 'o', name: 'Online-Go', format: 'go', disguise: 'A private collection of Go games', where: 'Which point each stone is played on',
    piece: ['stone', 'stones'], group: 'ogs',
    load: async () => { const m = await import('../ogs/src/ogs-backend.js'); return { Backend: m.OgsBackend, limits: m.LIMITS }; },
    drawn: r => r.moves, pieces: r => r.moves.length,
    caution: 'Online-Go’s documentation doesn’t say whether this login works for its game library, so connecting may be refused. Its login gives WWDB more access than it needs, because Online-Go has nothing narrower.',
    revoke: null, // Online-Go documents no page for it. The login ends after 30 days
  },
  {
    id: 'visualizer', code: 'v', name: 'Visualizer', format: 'espresso', disguise: 'Very uneven espresso shots', where: 'Pressure and flow, four times a second',
    piece: ['sample', 'samples'], group: 'visualizer',
    load: async () => { const m = await import('../visualizer/src/visualizer-backend.js'); return { Backend: m.VisualizerBackend, limits: m.LIMITS }; },
    drawn: r => r.shot, pieces: r => r.shot.elapsed.length,
    unavailable: 'Not available yet: Visualizer’s owner hasn’t been asked.',
    revoke: 'https://visualizer.coffee/profile/edit',
  },
  {
    id: 'todoist', code: 'k', name: 'Todoist', format: 'chores', disguise: 'Chores with very specific deadlines', where: 'When each chore is due, and how urgent it is',
    piece: ['chore', 'chores'], group: 'todoist',
    load: async () => { const m = await import('../todoist/src/todoist-backend.js'); return { Backend: m.TodoistBackend, limits: m.LIMITS }; },
    drawn: r => r.chores, pieces: r => r.chores.length,
    caution: 'Todoist’s token opens your whole account, because it has nothing narrower. From 2030, the chores start showing up under Today.',
    pasted: 'WWDB has forgotten your Todoist token, but the token still works. To end it, issue a new one as described at',
    revoke: 'https://www.todoist.com/help/articles/find-your-api-token-Jpzx9IIlB',
  },
  {
    id: 'habitica', code: 'h', name: 'Habitica', format: 'rewards', disguise: 'Rewards nobody can afford', where: 'The price of each reward, in gold',
    piece: ['reward', 'rewards'], group: 'habitica',
    load: async () => { const m = await import('../habitica/src/habitica-backend.js'); return { Backend: m.HabiticaBackend, limits: m.LIMITS }; },
    options: { client: '5150cccc-0000-4000-8000-00000000f00d-WWDB' }, // made up. Real use needs the Habitica user ID of whoever runs WWDB
    drawn: r => r.rewards, pieces: r => r.rewards.length,
    unavailable: 'Not available yet: Habitica’s small team hasn’t been asked.',
    revoke: null, // there is no login for it in the app yet
  },
  {
    id: 'github', code: 'g', name: 'GitHub', format: 'scripts', disguise: 'A repository of empty scripts', where: 'Which files are allowed to run',
    piece: ['file', 'files'], group: 'github',
    load: async () => { const m = await import('../github/src/github-backend.js'); return { Backend: m.GitHubBackend, limits: m.LIMITS }; },
    options: { repo: 'sim-user/wwdb-data' },
    drawn: r => r.files, pieces: r => r.files.length,
    caution: 'Use a private repository made only for this. GitHub’s rules forbid excessive automated activity, and whether this counts is GitHub’s call.',
    pasted: 'WWDB has forgotten your GitHub token, but the token still works until it expires. Delete it at',
    revoke: 'https://github.com/settings/personal-access-tokens',
    leaves: 'GitHub keeps deleted branches for a while, encrypted. To remove everything, delete the repository yourself:',
  },
];
export const platform = id => PLATFORMS.find(p => p.id === id);
