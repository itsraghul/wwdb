// The page. Practice mode is always on first, and real mode never touches the simulators.
import { PLATFORMS, platform, CONSENT } from './platforms.js';
import { openPractice, waitText, LATENCY } from './practice.js';
import { loginSteps, makeAuth, signIn, warmGoogle } from './login.js';
import { addSave, addRead, track, rank, duration, short, timeForGb, CEILINGS, SHAME } from './leaderboard.js';
import { startRaid, isPiece, pieceName } from './raid-panel.js';
import { draw, faceDown } from './drawings.js';
import { startTryIt } from './try-it.js';
import { el, plural, outside, pressTwice } from './dom.js';

const $ = id => document.getElementById(id);
const RECORDS = ['record', 'records'];
// The public site is built with practice mode only. See scripts/build.mjs.
const PRACTICE_ONLY = document.body.hasAttribute('data-practice-only');
let mode = 'practice', practice = null, busy = false, onPiece = null;

// Only public IDs and counts are ever stored here, never tokens, passphrases or records.
const store = {
  get: name => { try { return JSON.parse(localStorage.getItem(`wwdb-${name}`)); } catch { return null; } },
  set: (name, value) => { try { localStorage.setItem(`wwdb-${name}`, JSON.stringify(value)); } catch {} },
};

// One per platform: { p, Backend, limits, broken, auth, db, open, rows, note, tone, lost, restart }.
// lost: the database was erased or replaced elsewhere. restart: only starting again can help.
const links = PLATFORMS.map(p => ({ p, auth: null, db: null, open: false, rows: null, note: 'Loading…', tone: '' }));
const opened = () => links.filter(l => l.open);
const signedIn = l => Boolean(l.open || l.auth);
const now = () => mode === 'practice' ? practice.clock.now() : performance.now();
const date = () => mode === 'practice' ? practice.clock.now() : Date.now();
const totals = () => mode === 'practice' ? practice.totals : store.get('real-totals') ?? {};

// ---------- status and busy state ----------
function say(text, bad = false) { $('status').textContent = text; $('bar').classList.toggle('bad', bad); }
function count(text, done, total) {
  $('progress').hidden = !text;
  $('count').textContent = text ?? '';
  if (text) { $('meter').max = total; $('meter').value = done; }
}
const paint = () => new Promise(r => setTimeout(r, 40)); // let the page draw, because chess blocks it

// Runs one job at a time. Buttons stay focusable, so keyboard users don't lose their place.
async function run(message, job) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  const from = document.activeElement, key = from?.dataset?.key, home = from?.closest?.('[data-home]');
  say(message);
  await paint();
  try { say(await job() ?? ''); }
  catch (e) { say(e.message, true); }
  finally {
    if (mode === 'practice') await practice?.keep(); // before the page looks idle, so a reload loses nothing
    count(null);
    onPiece = null;
    busy = false;
    document.body.classList.remove('busy');
    if (mode === 'practice' && practice) renderSeen();
    if (document.activeElement === document.body && from !== document.body) {
      const again = key && document.querySelector(`[data-key="${CSS.escape(key)}"]`);
      const place = again && again.offsetParent ? again : home?.hidden ? $('use-title') : home?.querySelector('h2');
      place?.focus({ preventScroll: true });
    }
  }
}
for (const type of ['click', 'submit']) document.addEventListener(type, e => {
  const act = e.target.closest?.('[data-act]') ?? (type === 'submit' && e.target.id && e.target);
  if (!busy || !act) return;
  e.preventDefault();
  e.stopPropagation();
}, true);

// ---------- connecting ----------
function newDatabase(link) {
  const { p } = link, inPractice = mode === 'practice' && practice, usageName = `usage-${p.id}`;
  link.requests = 0;
  const send = inPractice ? inPractice.fetch(p.id) : globalThis.fetch.bind(globalThis);
  return new link.Backend({
    getToken: () => link.auth?.token() ?? null,
    fetch: (...request) => { link.requests++; return send(...request); },
    onWait: ms => say(waitText(p.name, ms, Boolean(inPractice))),
    onProgress: step => {
      count(`${p.piece[0]} ${step.done} of ${step.total}`, step.done, step.total);
      onPiece?.(step);
      if (inPractice) keepSoon();
    },
    ...(inPractice
      ? { usage: inPractice.usage(p.id), wait: inPractice.clock.sleep, now: inPractice.clock.now, ...p.options }
      : { usage: { get: () => store.get(usageName), set: v => store.set(usageName, v) }, ...link.auth?.options }),
  });
}
let lastKeep = 0;
function keepSoon() { if (Date.now() - lastKeep > 1000) { lastKeep = Date.now(); practice.keep(); } }

function close(link, note = 'Not connected', tone = '') {
  link.db?.lock();
  noRestart(link);
  Object.assign(link, { auth: null, db: null, open: false, rows: null, lost: false, pulled: false, note, tone });
}
// Anything that uses an open database. An ended login closes that platform.
async function using(link, job) {
  try { return await job(link.db); }
  catch (e) {
    if (e.code === 'auth') { close(link, e.message, 'bad'); renderAll(); }
    throw e;
  }
}
// how: 'connect', or 'startOver' to delete what is left and set up a new database.
async function openLink(link, passphrase, how = 'connect') {
  const { p } = link;
  noRestart(link);
  link.lost = false;
  link.note = 'Opening…'; link.tone = '';
  renderChoices();
  say(`Opening ${p.name}…`);
  await paint();
  try {
    const db = newDatabase(link);
    await db[how](passphrase);
    link.db = db; link.open = true; link.tone = 'good'; link.note = 'Connected';
  } catch (e) {
    link.note = e.message; link.tone = 'bad';
    if (e.code === 'auth') link.auth = null;
    if (e.startOver) offerRestart(link, passphrase);
    return false;
  }
  try { await refresh(link); } catch (e) { link.listError = e.message; }
  return link.open;
}
// Trouble with one record comes back inside the list. So when the list itself reports a conflict, the database
// this window opened is gone: another window erased it or set it up again.
function lose(link, why) {
  link.db.lock();
  Object.assign(link, { db: null, open: false, rows: null, lost: true, note: why, tone: 'bad' });
  ticked.add(link.p.id);
  renderAll();
}
const again = (link, place) => el('button', { type: 'button', 'data-act': true, 'data-key': `again-${place}-${link.p.id}`, 'aria-label': `Connect ${link.p.name} again`, onclick: () => {
  ticked.clear();
  ticked.add(link.p.id);
  renderChoices();
  $('pass').focus();
  say(`Enter your passphrase to connect ${link.p.name} again.`);
} }, 'Connect again');

// Starting again needs the passphrase that was just typed. It is kept for two minutes at most, and dropped as
// soon as it is used, another connection starts, or the platform is closed.
const RESTART_TIME = 120_000;
function offerRestart(link, passphrase) {
  noRestart(link);
  link.restart = { passphrase, timer: setTimeout(() => {
    noRestart(link);
    if (mode === 'practice') link.auth = null;
    link.note += ' Connect again if you still want to start again.';
    renderAll();
  }, RESTART_TIME) };
}
function noRestart(link) { clearTimeout(link.restart?.timer); link.restart = null; }
function startAgain(link) {
  const { p } = link, passphrase = link.restart?.passphrase;
  noRestart(link);
  if (!passphrase) return;
  run(`Starting ${p.name} again…`, async () => {
    const good = await openLink(link, passphrase, 'startOver');
    if (mode === 'practice' && !good && !link.restart) link.auth = null;
    renderAll();
    if (!good) throw new Error(`${p.name} did not start again. ${link.note}`);
    return `${p.name} has a new, empty database.`;
  });
}
// saved: the key that was just saved here, if any.
async function refresh(link, saved) {
  link.rows = null; link.listError = null;
  try { link.rows = await using(link, db => db.list()); }
  catch (e) {
    if (e.code === 'conflict') { tally(link, t => ({ ...t, kept: track(t?.kept, [], date()) })); lose(link, e.message); } // nothing in it can be read any more
    throw e;
  }
  link.note = `Connected, ${plural(link.rows.length, RECORDS)}`;
  tally(link, t => ({ ...t, kept: track(t?.kept, link.rows, date(), saved) }));
}

// Changes the leaderboard numbers of one platform.
function tally(link, change) {
  const all = totals();
  all[link.p.id] = change(all[link.p.id]);
  if (mode === 'real') store.set('real-totals', all);
}
// A record the user deletes on purpose doesn't count as lost.
const forgetAge = (link, title) => tally(link, t => { const { [title]: _, ...kept } = t?.kept ?? {}; return { ...t, kept }; });

const canUse = l => l.Backend && (mode === 'real' ? !l.p.unavailable : practice);
const ticked = new Set(PLATFORMS.map(p => p.id));
const chosen = () => links.filter(l => canUse(l) && !l.open && ticked.has(l.p.id));

$('connect').addEventListener('submit', e => {
  e.preventDefault();
  const passphrase = $('pass').value, picked = chosen(), google = $('google-id').value.trim(), trello = $('trello-key').value.trim(), ogs = $('ogs-id').value.trim();
  const todoist = $('todoist-token').value.trim(), repo = $('github-repo').value.trim(), github = $('github-token').value.trim();
  const needs = group => mode === 'real' && picked.some(l => l.p.group === group && !l.auth?.token());
  const stop = (id, text) => { say(text, true); $(id)?.focus(); };
  if (!picked.length) return stop(null, 'Tick at least one platform that isn’t connected yet.');
  if (needs('google') && !google) return stop('google-id', 'Enter your Google client ID.');
  if (needs('trello') && !trello) return stop('trello-key', 'Enter your Trello API key.');
  if (needs('ogs') && !ogs) return stop('ogs-id', 'Enter your Online-Go client ID.');
  if (needs('todoist') && !todoist) return stop('todoist-token', 'Paste your Todoist API token.');
  if (needs('github') && !/^[\w-]+\/[\w.-]+$/.test(repo)) return stop('github-repo', 'Enter the GitHub repository as owner/name.');
  if (needs('github') && !github) return stop('github-token', 'Paste your GitHub token.');
  if (passphrase.length < 8) return stop('pass', 'Enter a passphrase of at least 8 characters.');
  $('pass').value = '';
  clearTokens();
  links.forEach(noRestart);
  run('Connecting…', async () => {
    if (mode === 'practice') {
      for (const link of picked) {
        const token = practice.sim(link.p.id).token, held = link.p.practiceToken?.(token) ?? token;
        link.auth = { token: () => held, signOut: async () => true };
      }
    } else {
      if (google) store.set('google-client', google);
      if (trello) store.set('trello-key', trello);
      if (ogs) store.set('ogs-client', ogs);
      if (repo) store.set('github-repo', repo);
      await signInTo(picked, { googleId: google, trelloKey: trello, ogsId: ogs, todoistToken: todoist, githubRepo: repo, githubToken: github });
    }
    let good = 0;
    for (const link of picked) if (link.auth?.token() && await openLink(link, passphrase)) good++;
    if (mode === 'practice') for (const link of links) if (!link.open && !link.restart) link.auth = null;
    renderAll();
    const failed = picked.length - good;
    if (failed) throw new Error(`${good ? `Connected ${plural(good, ['platform', 'platforms'])}. ` : ''}${plural(failed, ['platform', 'platforms'])} did not connect. The list above says why.`);
    return `Connected ${plural(good, ['platform', 'platforms'])}.`;
  });
});

function clearTokens() { for (const id of ['todoist-token', 'github-token']) $(id).value = ''; }

// Each login needs its own click, or the browser blocks its popup.
async function signInTo(picked, ids) {
  let give;
  const cancelled = new Promise((_, reject) => { give = () => reject(new Error('Login was cancelled. Close the login window if it is still open.')); });
  cancelled.catch(() => {});
  $('cancel').onclick = () => give();
  $('login-step').hidden = false;
  try {
    const steps = loginSteps(picked.filter(l => !l.auth?.token()).map(l => l.p));
    for (const [i, step] of steps.entries()) {
      const mine = step.platforms.map(p => links.find(l => l.p === p));
      try {
        const auth = await makeAuth(step, ids);
        if (step.pasted) { mine.forEach(l => { l.auth = auth; l.note = 'Token pasted'; l.tone = ''; }); continue; }
        if (i) await nextPress(`Continue to ${step.name} login`, cancelled);
        mine.forEach(l => { l.note = 'Waiting for the login window…'; l.tone = ''; });
        renderChoices();
        say(`Log in to ${step.name} in the window that opened.`);
        await signIn(step, auth, cancelled);
        mine.forEach(l => { l.auth = auth; l.note = 'Signed in'; });
      } catch (e) { mine.forEach(l => { l.note = e.message; l.tone = 'bad'; }); }
      renderChoices();
    }
  } finally { $('login-step').hidden = true; $('continue').hidden = true; }
}
function nextPress(label, cancelled) {
  const button = $('continue');
  button.textContent = label;
  button.hidden = false;
  button.focus();
  say(`Press “${label}” to go on.`);
  return Promise.race([cancelled, new Promise(r => { button.onclick = r; })]).finally(() => { button.hidden = true; });
}

// ---------- records ----------
$('save').addEventListener('submit', e => {
  e.preventDefault();
  const link = links.find(l => l.p.id === $('to').value), key = $('key').value.trim(), value = $('value').value;
  if (!link?.open) return say('Choose a connected platform.', true);
  if (!key) { say('Enter a key.', true); return $('key').focus(); }
  if (isPiece({ key })) { say('Keys that start with “raid:” are kept for RAID records. Choose another.', true); return $('key').focus(); }
  run(link.p.id === 'lichess' ? 'Playing chess… The page may freeze for a moment.' : `Saving to ${link.p.name}…`, () => save(link, key, value));
});
async function save(link, key, value) {
  const { p } = link, pending = faceDown(p.piece);
  $('drawn-where').textContent = p.name;
  $('drawn').replaceChildren();
  $('drawn-info').textContent = 'Saving…';
  onPiece = step => { if (!pending.node.isConnected) $('drawn').replaceChildren(pending.node); pending.update(step); };
  link.requests = 0;
  const started = now();
  let result;
  try { result = await using(link, db => db.put(key, value)); }
  catch (e) {
    $('drawn').replaceChildren();
    $('drawn-info').textContent = 'The last save did not finish.';
    if (link.open) await refresh(link).catch(() => {}); // a dropped save may still have landed
    renderAll();
    throw e;
  }
  onPiece = null;
  const bytes = new TextEncoder().encode(JSON.stringify({ k: key, v: value })).length, pieces = p.pieces(result);
  const took = { bytes, ms: now() - started, requests: link.requests, pieces };
  tally(link, t => addSave(t, took));
  count(null);
  $('drawn').replaceChildren(draw(p.format, p.drawn(result)));
  $('drawn-info').replaceChildren(`${plural(bytes, ['byte', 'bytes'])} became ${plural(pieces, p.piece)}, encrypted. `, mode === 'real' && (result.url ?? link.db.url) ? outside(result.url ?? link.db.url, `See it on ${p.name}`) : '');
  renderBoard();
  let trouble = '';
  try { await refresh(link, key); } catch (e) { link.listError = e.message; trouble = ` The list could not be read again. ${e.message}`; }
  renderAll();
  return (result.warning ?? `Saved to ${p.name}.`) + trouble;
}

function renderRecords() {
  const shown = links.filter(l => l.open || l.lost);
  $('records').hidden = !shown.length;
  $('rows').replaceChildren(...shown.map(link => {
    const { p } = link;
    if (link.lost) return el('section', { class: 'win', 'aria-label': `Records on ${p.name}` }, el('header', {}, el('h3', {}, p.name)),
      el('div', { class: 'body' }, el('p', { class: 'broken' }, link.note), el('div', { class: 'buttons' }, again(link, 'records'))));
    const reread = () => run(`Reading ${p.name}…`, async () => { await refresh(link).finally(renderAll); return `${p.name} is up to date.`; });
    const list = link.rows?.length ? el('ul', {}, link.rows.map(row => recordRow(link, row)))
      : el('p', {}, link.listError ? `The list could not be read. ${link.listError}` : 'No records yet.');
    return el('section', { class: 'win', 'aria-label': `Records on ${p.name}` },
      el('header', {}, el('h3', {}, p.name), el('span', {}, p.disguise)),
      el('div', { class: 'body' }, list, el('div', { class: 'buttons' },
        el('button', { type: 'button', 'data-act': true, 'data-key': `refresh-${p.id}`, 'aria-label': `Refresh ${p.name}`, onclick: reread }, 'Refresh'),
        mode === 'real' && link.db.url && outside(link.db.url, `Open ${p.name}`))));
  }));
}
function recordRow(link, row) {
  const { p } = link, name = isPiece(row) ? pieceName(row.key) : row.key ?? `Record ${row.title}`, id = `${p.id}-${row.title}`;
  const change = (message, job, done) => run(message, async () => {
    try { await using(link, job); } finally { if (link.open) await refresh(link).catch(e => { link.listError = e.message; }); renderAll(); }
    return done;
  });
  if (row.error) return el('li', {}, el('b', {}, name), el('p', { class: 'broken' }, row.error), el('div', { class: 'buttons' },
    row.code === 'unfinished' && link.db.discard && el('button', { type: 'button', 'data-act': true, 'data-key': `back-${id}`, onclick: () => change('Going back…', db => db.discard(row.title), 'Removed the unfinished save. If there was an older version, it is back.') }, 'Go back to the older version'),
    ['damaged', 'unfinished', 'conflict'].includes(row.code) && pressTwice('Remove broken record', say, () => change('Removing…', async db => { await db.forget(row.title); forgetAge(link, row.title); }, `Removed the broken record from ${p.name}.`), { 'data-key': `forget-${id}` })));
  const value = el('span', {}, isPiece(row) ? 'Read it under RAID.' : typeof row.value === 'string' ? row.value : JSON.stringify(row.value));
  return el('li', {}, el('b', {}, name), value, el('div', { class: 'buttons' },
    el('button', { type: 'button', 'data-act': true, 'data-key': `read-${id}`, 'aria-label': `Read ${name} from ${p.name}`, onclick: () => run(`Reading ${name} from ${p.name}…`, async () => {
      try {
        const started = now(), got = await using(link, db => db.get(row.key)), ms = now() - started;
        if (got === undefined) { await refresh(link); renderAll(); throw new Error(`${p.name} no longer has ${name}.`); }
        tally(link, t => addRead(t, { bytes: new TextEncoder().encode(JSON.stringify({ k: row.key, v: got })).length, ms }));
        renderBoard();
        value.textContent = typeof got === 'string' ? got : JSON.stringify(got);
        return `${p.name} returned ${name}: ${value.textContent}`;
      } catch (e) { if (link.open && ['damaged', 'unfinished', 'conflict'].includes(e.code)) { await refresh(link).catch(() => {}); renderAll(); } throw e; }
    }) }, 'Read'),
    pressTwice('Delete', () => say(`Press the button again to delete ${name} from ${p.name}.`), () => change(`Deleting ${name}…`, async db => { await db.delete(row.key); forgetAge(link, row.title); }, `Deleted ${name} from ${p.name}.`), { 'data-key': `delete-${id}` })));
}

const raid = startRaid({ $, links, run, refresh, forget: forgetAge, renderAll, say, now: () => date() });

// ---------- what the platform sees ----------
const DAMAGE = { move: ['Move a', 'Moved a'], remove: ['Remove a', 'Removed a'], edit: ['Change a', 'Changed a'] };
const damageWords = (p, kind) => kind === 'move' && p.piece[0] === 'move' ? ['Misplace a', 'Misplaced a'] : DAMAGE[kind]; // "Move a move" reads badly
const MOST_ITEMS = 60;
function renderSeen() {
  if (mode !== 'practice' || !practice) return $('accounts').replaceChildren();
  const scrolled = new Map([...document.querySelectorAll('[data-box]')].map(o => [o.dataset.box, o.scrollTop]));
  $('accounts').replaceChildren(...links.map(({ p }) => {
    const boxes = practice.sim(p.id).view();
    return el('section', { class: 'win', 'aria-label': `The simulated ${p.name} account` }, el('header', {}, el('h3', {}, p.name), el('span', {}, p.where)),
      el('div', { class: 'body' }, boxes.length ? el('div', { class: 'shelf' }, boxes.map(box => seenBox(p, box))) : el('p', {}, 'Nothing here yet. Connect and save a record.')));
  }));
  for (const o of document.querySelectorAll('[data-box]')) o.scrollTop = scrolled.get(o.dataset.box) ?? 0;
}
// Pixels are shown as pixels and moves as moves. Everything else is a list.
function contents(p, box) {
  if (!box.items.length) return el('p', {}, 'Empty');
  const label = `${box.name}, ${plural(box.items.length, p.piece)}`, item = i => p.id === 'youtube' ? videoTitle(i) : i;
  if (p.format === 'pixels') return el('div', { class: 'pixels small', role: 'img', 'aria-label': label, css: { '--columns': box.columns } }, box.items.map(c => el('i', { css: { background: c || 'transparent' } })));
  if (p.format === 'chess') return el('p', { class: 'moves', tabindex: 0, role: 'group', 'aria-label': label, 'data-box': `${p.id}-${box.id}` }, box.items.map((m, i) => (i % 2 ? m : `${i / 2 + 1}. ${m}`)).join(' '));
  return [el('ol', { tabindex: 0, 'data-box': `${p.id}-${box.id}`, 'aria-label': label }, box.items.slice(0, MOST_ITEMS).map(i => el('li', {}, item(i)))),
    box.items.length > MOST_ITEMS && el('p', {}, `And ${plural(box.items.length - MOST_ITEMS, p.piece)} more.`)];
}
function seenBox(p, box) {
  const ours = /wwdb|^art-|^cover|^[0-9a-f]{24}-/i.test(box.name);
  return el('div', { class: 'box' }, el('h4', {}, box.name),
    contents(p, box),
    ours && box.items.length > 0 && el('div', { class: 'buttons', role: 'group', 'aria-label': `Damage ${box.name} by hand` }, Object.keys(DAMAGE).map(kind =>
      el('button', { type: 'button', 'data-act': true, 'data-key': `${kind}-${p.id}-${box.id}`, onclick: () => damage(p, box, kind) }, `${damageWords(p, kind)[0]} ${p.piece[0]}`))));
}
const videoTitle = id => { try { return platform('youtube').options.alphabet.title(id); } catch { return id; } };
function damage(p, box, kind) {
  run(`Damaging ${p.name} by hand…`, async () => {
    if (!practice.sim(p.id).tamper(kind, box.id)) return `Nothing changed. There is no ${p.piece[0]} here that can be changed that way.`;
    const did = `${damageWords(p, kind)[1]} ${p.piece[0]} on ${p.name}.`, link = links.find(l => l.p === p);
    if (/cover/i.test(box.name)) return `${did} That was the cover, which holds the passphrase check. The next connect should refuse it.`;
    if (!link.open) return `${did} Connect ${p.name} to see what WWDB makes of it.`;
    await refresh(link).finally(renderAll);
    const broken = link.rows.filter(r => r.error);
    return broken.length ? `${did} WWDB noticed, and returns no value for ${plural(broken.length, RECORDS)}.` : `${did} WWDB still reads every record correctly.`;
  });
}

// ---------- trouble ----------
const trouble = () => ({ drops: $('drops').checked, slow: $('slow').checked, down: $('down').value });
$('down').append(...PLATFORMS.map(p => el('option', { value: p.id }, p.name)));
for (const id of ['drops', 'slow', 'down']) $(id).addEventListener('change', () => {
  practice.trouble(trouble());
  const { drops, slow, down } = trouble(), on = [drops && 'dropped connections', slow && 'slow-downs', down && `${platform(down).name} down`].filter(Boolean);
  say(on.length ? `Trouble is on: ${on.join(', ')}.` : 'Trouble is off.');
});
$('tomorrow').addEventListener('click', () => run('Moving time on…', async () => { practice.clock.skip(86_400_000); return 'Practice time moved on by a day. The daily limits have reset.'; }));
$('month').addEventListener('click', () => run('Moving time on by 30 days…', async () => {
  practice.clock.skip(30 * 86_400_000);
  for (const link of opened()) { say(`Looking for old records on ${link.p.name}…`); await refresh(link).catch(e => { link.listError = e.message; }); }
  renderAll();
  return 'Practice time moved on by 30 days. The leaderboard shows which records lasted.';
}));
$('practice-buttons').append(pressTwice('Reset practice accounts', () => say('Press the button again to delete every practice account and record.'), () => run('Resetting…', async () => {
  links.forEach(l => close(l));
  await practice.reset();
  practice = await openPractice();
  practice.trouble(trouble());
  clearDrawing();
  renderAll();
  return 'Practice accounts are empty again.';
}), { 'data-key': 'reset' }));

// ---------- leaderboard ----------
function renderBoard() {
  const most = Math.max(...links.map(l => l.limits?.dailyBytes ?? 0)); // each connector sets its own
  $('cap-note').textContent = most ? `WWDB itself stops at ${plural(most, ['byte', 'bytes'])} a day or fewer on each platform. At that pace, 1 GB takes at least ${duration(timeForGb(most))}.` : '';
  if (mode === 'practice' && !practice) return;
  const rows = rank(totals()), fact = (name, value) => [el('dt', {}, name), el('dd', {}, value)];
  $('board-kind').textContent = mode === 'practice' ? 'Measured in simulation' : 'Measured on your accounts';
  $('board-note').textContent = !rows.length ? 'Save a record to enter a platform.'
    : mode === 'practice' ? `From this browser’s practice saves. The simulators pretend each request takes ${LATENCY} ms, so these are not real speeds. Waits count in full.`
      : 'From this browser’s saves to your real accounts.';
  $('board').replaceChildren(...rows.map((r, i) => el('li', {}, el('b', {}, `${i + 1}. ${platform(r.id).name}`),
    el('p', { class: 'total' }, `1 GB in ${duration(r.gbMs)}`),
    el('dl', {}, el('div', {}, fact('Time per byte', duration(r.msPerByte))), el('div', {}, fact('Requests per byte', short(r.requestsPerByte))),
      el('div', {}, fact('Reading, per byte', r.readMsPerByte === null ? 'Press Read to measure' : duration(r.readMsPerByte))),
      ...[[30, r.after30], [90, r.after90]].map(([days, k]) => el('div', {}, fact(`Readable after ${days} days`, k ? `${k.ok} of ${k.of}` : 'None that old yet'))),
      el('div', {}, fact(`${platform(r.id).piece[1]} per byte`.replace(/^./, c => c.toUpperCase()), short(r.piecesPerByte))), el('div', {}, fact('Based on', `${plural(r.saves, ['save', 'saves'])}, ${plural(r.bytes, ['byte', 'bytes'])}`))),
    shame(platform(r.id)))));
}
// There is no WWDB server to count votes, so this is only your own.
function shame(p) {
  const votes = store.get('shame') ?? {}, mine = votes[p.id] ?? 0;
  return el('label', {}, 'Your humiliation score', el('select', { 'data-key': `shame-${p.id}`, 'aria-label': `Your humiliation score for ${p.name}`, onchange: e => store.set('shame', { ...store.get('shame'), [p.id]: Number(e.target.value) }) },
    SHAME.map((words, n) => el('option', { value: n, selected: n === mine }, n ? `${n}: ${words}` : words))));
}
$('ceilings').replaceChildren(...CEILINGS.map(c => el('li', {}, el('b', {}, c.name), el('p', { class: 'total' }, `1 GB in about ${duration(timeForGb(c.bytesPerDay))}`), el('p', { class: 'help' }, `${c.basis}.`))));

// ---------- leaving ----------
function renderLeave() {
  const inside = links.filter(signedIn), all = inside.filter(l => l.open);
  $('leave').hidden = !inside.length;
  $('exits').replaceChildren(...inside.map(l => el('li', {}, el('b', {}, l.p.name), el('div', { class: 'buttons' },
    el('button', { type: 'button', 'data-act': true, 'data-key': `out-${l.p.id}`, 'aria-label': `Disconnect ${l.p.name}`, onclick: () => run(`Disconnecting ${l.p.name}…`, () => leave([l], false)) }, 'Disconnect'),
    l.open && pressTwice('Delete everything and disconnect', () => say(`Press the button again to delete every WWDB record on ${l.p.name}.`), () => run(`Deleting everything on ${l.p.name}…`, () => leave([l], true)), { 'data-key': `erase-${l.p.id}` })))));
  $('exit-all').replaceChildren(...(all.length > 1 ? [
    el('button', { type: 'button', 'data-act': true, 'data-key': 'out-all', onclick: () => run('Disconnecting…', () => leave(inside, false)) }, 'Disconnect all'),
    pressTwice('Delete everything everywhere', () => say(`Press the button again to delete every WWDB record on ${plural(all.length, ['platform', 'platforms'])}.`), () => run('Deleting everything…', () => leave(inside, true)), { 'data-key': 'erase-all' }),
  ] : []));
}
async function leave(list, erase) {
  const notes = [], failed = new Set(), note = (...parts) => notes.push(el('li', {}, parts));
  if (erase) for (const link of list.filter(l => l.open)) {
    const { p } = link;
    say(`Deleting everything on ${p.name}…`);
    await paint();
    try {
      const left = await link.db.erase() ?? [];
      Object.assign(link, { open: false, db: null, rows: null, note: 'Everything deleted', tone: '' });
      tally(link, t => ({ ...t, kept: {} }));
      if (p.erased) note(`${p.name}: ${p.erased}`);
      if (left.length) note(`${p.name}: ${p.leaves ?? 'Remove these yourself:'} `, left.flatMap(url => [mode === 'real' ? outside(url, url) : url, ' ']), mode === 'practice' && '(simulated)');
    } catch (e) {
      failed.add(p.group);
      if (link.open) await refresh(link).catch(() => {});
      note(link.open ? `${p.name} was not fully deleted, so WWDB stays connected. ${e.message}` : `${p.name} was not deleted. ${e.message}`);
    }
  }
  const groups = new Set(list.map(l => l.p.group).filter(g => !failed.has(g)));
  for (const group of groups) {
    const members = links.filter(l => l.p.group === group && signedIn(l)), extra = members.filter(l => l.open && !list.includes(l));
    for (const auth of new Set(members.map(l => l.auth).filter(Boolean))) {
      if (await auth.signOut() === false) { const { name, revoke, pasted } = members[0].p; pasted ? note(`${pasted} `, outside(revoke, revoke)) : revoke ? note(`${name} did not confirm the sign-out. Remove WWDB yourself at `, outside(revoke, revoke)) : note(`${name} did not confirm the sign-out. This page has forgotten the login, and it ends by itself within 30 days.`); }
    }
    if (extra.length) note(`${extra.map(l => l.p.name).join(' and ')} ${extra.length === 1 ? 'was' : 'were'} disconnected too, because Google ends all of WWDB’s permissions at once. The records there are untouched.`);
    members.forEach(l => close(l));
  }
  if (!opened().length) clearDrawing();
  $('leftovers').replaceChildren(...notes);
  $('leftovers').hidden = !notes.length;
  renderAll();
  if (failed.size) throw new Error('Not everything was deleted. See the notes at the end of the page.');
  return `${erase ? 'Deleted and disconnected.' : 'Disconnected. Your records are still there.'}${notes.length ? ' See the notes at the end of the page.' : ''}`;
}

// ---------- modes ----------
$('consent-text').textContent = CONSENT;
$('agree').addEventListener('change', () => { $('agree-button').disabled = !$('agree').checked; });
$('switch').addEventListener('click', () => {
  if (PRACTICE_ONLY) return;
  if (mode === 'practice') { $('agree').checked = false; $('agree-button').disabled = true; $('consent').returnValue = ''; $('consent').showModal(); return; }
  run('Leaving real accounts…', async () => {
    const inside = links.filter(signedIn);
    if (inside.length) await leave(inside, false);
    setMode('practice');
    return 'Back in practice mode.';
  });
});
$('consent').addEventListener('close', () => {
  if ($('consent').returnValue !== 'yes' || !$('agree').checked) return;
  run('Switching…', async () => { links.forEach(l => close(l)); setMode('real'); return 'Real accounts are on. Nothing is connected yet.'; });
});
function setMode(next) {
  if (PRACTICE_ONLY && next !== 'practice') throw new Error('Real accounts are switched off here.');
  mode = next;
  document.body.dataset.mode = mode;
  clearDrawing();
  if (mode === 'real') { $('google-id').value = store.get('google-client') ?? ''; $('trello-key').value = store.get('trello-key') ?? ''; $('ogs-id').value = store.get('ogs-client') ?? ''; $('github-repo').value = store.get('github-repo') ?? ''; }
  clearTokens();
  // Nothing is ticked at first in real mode, so no outside address is contacted before the user picks one.
  ticked.clear();
  if (mode === 'practice') PLATFORMS.forEach(p => ticked.add(p.id));
  links.forEach(l => close(l));
  renderAll();
}
function clearDrawing() { $('drawn').replaceChildren(); $('drawn-where').textContent = ''; $('drawn-info').textContent = 'Save a record to see it here.'; }

// ---------- drawing the page ----------
function renderChoices() {
  const real = mode === 'real';
  $('choices').replaceChildren(...links.map(l => {
    const { p } = l, ready = canUse(l), id = `use-${p.id}`;
    const note = l.broken ?? (real ? p.unavailable ?? l.note : practice ? l.note : 'The practice simulator could not be loaded.');
    const box = el('input', { type: 'checkbox', id, 'data-act': true, 'data-key': id, disabled: !ready || l.open, checked: ready && (l.open || ticked.has(p.id)) });
    box.addEventListener('change', () => { box.checked ? ticked.add(p.id) : ticked.delete(p.id); renderFields(); });
    return el('div', {}, el('label', { class: 'tick' }, box, el('span', {}, el('b', {}, p.name), p.disguise, el('span', { class: `note ${l.broken ? 'bad' : l.tone}` }, note))),
      l.lost && el('div', { class: 'more-to-do' }, again(l, 'choices')),
      l.restart && el('div', { class: 'more-to-do' }, el('p', { id: `restart-${p.id}` }, `Starting again deletes whatever is left in this database on ${p.name}. It can’t be undone.`),
        pressTwice('Start again', () => say(`Press the button again to delete whatever is left in this database on ${p.name} and set up a new one.`), () => startAgain(l), { 'data-key': `restart-${p.id}`, 'aria-label': `Start again on ${p.name}`, 'aria-describedby': `restart-${p.id}` })),
      real && p.caution && el('p', { class: 'legal' }, p.caution),
      real && p.legal && el('p', { class: 'legal' }, `Using ${p.name} here means you accept `, outside(p.legal.terms, `${p.name}’s Terms of Service`), '. You can remove WWDB’s access at any time in ', outside(p.legal.revoke, 'your Google account'), '.'));
  }));
  renderFields();
}
function showLimit() {
  const link = links.find(l => l.p.id === $('to').value);
  $('to-help').textContent = link?.db ? `Up to ${link.limits.recordBytes.toLocaleString('en-US')} bytes a record here, including the key.` : '';
}
$('to').addEventListener('change', showLimit);
function renderFields() {
  const real = mode === 'real', wants = group => real && chosen().some(l => l.p.group === group);
  $('real-fields').hidden = !real;
  $('secret').hidden = !links.some(l => canUse(l) && !l.open);
  for (const [group, field, help] of [['google', 'google-field', 'google-help'], ['trello', 'trello-field', 'trello-help'], ['ogs', 'ogs-field', 'ogs-help'], ['todoist', 'todoist-field', 'todoist-help'], ['github', 'github-field', 'github-help']]) $(field).hidden = $(help).hidden = !wants(group);
  if (wants('google')) warmGoogle();
}
function renderAll() {
  const real = mode === 'real';
  $('banner').textContent = real ? 'Real accounts: WWDB writes to your own accounts. This has never been tried against the real services.' : 'Practice mode: simulated accounts on this computer. Nothing is sent anywhere.';
  $('mode-now').textContent = real ? 'Real accounts are on' : 'Practice mode is on';
  $('mode-text').textContent = real ? 'WWDB now talks to your own accounts. This part has only been built, never tried against the real services. Switching back signs you out and leaves your records where they are.'
    : 'You are using thirteen simulated accounts. They work like the real ones as far as the official documentation goes, and they stay in this browser after a reload.';
  $('switch').textContent = real ? 'Back to practice mode' : 'Use real accounts';
  $('switch').hidden = PRACTICE_ONLY;
  document.querySelectorAll('[data-practice]').forEach(s => { s.hidden = real; });
  $('practice-note').textContent = practice?.note ?? '';
  const to = $('to').value;
  $('to').replaceChildren(...opened().map(l => el('option', { value: l.p.id }, `${l.p.name}: ${l.p.disguise.toLowerCase()}`)));
  if (opened().some(l => l.p.id === to)) $('to').value = to;
  $('work').hidden = !opened().length;
  showLimit();
  renderChoices(); renderRecords(); raid.render(); renderSeen(); renderBoard(); renderLeave();
}
addEventListener('beforeunload', e => { if (busy && mode === 'real') e.preventDefault(); });

// ---------- start ----------
startTryIt($('sample'), $('another'), $('formats'));
run('Setting up practice accounts…', async () => {
  const [opening] = await Promise.allSettled([openPractice(), ...links.map(async l => {
    try { Object.assign(l, await l.p.load()); l.note = 'Not connected'; }
    catch { l.broken = `${l.p.name} is switched off, because its connector could not be loaded.`; }
  })]);
  if (opening.status === 'fulfilled') practice = opening.value;
  else {
    renderAll();
    throw new Error('Practice mode could not start, because the simulators did not load. Reload the page to try again.');
  }
  renderAll();
  return practice.note;
});
