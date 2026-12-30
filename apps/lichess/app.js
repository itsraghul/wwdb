import { Chess } from 'chess.js';
import { LichessAuth } from './src/lichess-auth.js';
import { LichessBackend } from './src/lichess-backend.js';

const $ = id => document.getElementById(id);
const PIECES = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const auth = new LichessAuth({ redirect: location.origin + '/' });
let db;
// Only the day and a byte count are kept, never data or tokens.
const usage = {
  get: () => { try { return JSON.parse(localStorage.getItem('wwdb-lichess-usage')); } catch { return null; } },
  set: v => { try { localStorage.setItem('wwdb-lichess-usage', JSON.stringify(v)); } catch {} },
};

function say(message, bad = false) { $('status').textContent = message; $('status').classList.toggle('bad', bad); }
function show(step) { for (const id of ['signin', 'unlock', 'db']) $(id).hidden = id !== step; }
async function run(message, job) {
  document.querySelectorAll('button').forEach(b => { b.disabled = true; });
  say(message);
  await new Promise(r => setTimeout(r, 30)); // let the message appear, because chess is slow
  try { say(await job() ?? ''); }
  catch (e) { say(e.message, true); if (e.code === 'auth') { db?.lock(); show('signin'); } }
  finally { document.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
}
function button(label, action) { const b = document.createElement('button'); b.textContent = label; b.onclick = action; return b; }
async function refresh() {
  const rows = await db.list();
  $('rows').replaceChildren(...rows.map(r => {
    const li = document.createElement('li'), b = document.createElement('b');
    b.textContent = r.key ?? r.title;
    li.append(b, r.error ?? (typeof r.value === 'string' ? r.value : JSON.stringify(r.value)));
    if (!r.error) li.append(document.createElement('br'), button('Delete', () => run('Deleting…', async () => { await db.delete(r.key); await refresh(); return 'Deleted.'; })));
    if (r.code === 'unfinished') li.append(document.createElement('br'), button('Discard the broken save', () => run('Discarding…', async () => { await db.discard(r.title); await refresh(); return 'Discarded. If an older version existed, it is back.'; })));
    return li;
  }));
  if (!rows.length) $('rows').textContent = 'No records yet.';
}
function draw(moves) {
  const g = new Chess();
  moves.forEach(m => g.move(m));
  $('board').replaceChildren(...g.board().flatMap((row, y) => row.map((p, x) => {
    const i = document.createElement('i');
    i.className = (x + y) % 2 ? 'dark' : '';
    i.textContent = p ? PIECES[p.color === 'w' ? p.type.toUpperCase() : p.type] + '\uFE0E' : '';
    return i;
  })));
  $('moves').textContent = moves.map((m, i) => (i % 2 ? m : `${i / 2 + 1}. ${m}`)).join(' ');
}

$('login').onclick = () => run('Opening Lichess…', async () => { location.assign(await auth.begin()); });
$('unlock').onsubmit = e => {
  e.preventDefault();
  run('Opening the database…', async () => {
    const next = new LichessBackend({ getToken: () => auth.token(), usage, onWait: ms => say(`Lichess asked us to slow down. Trying again in ${Math.round(ms / 60_000)} min…`) });
    await next.connect($('pass').value);
    db = next;
    $('pass').value = '';
    await refresh();
    show('db');
    return 'Connected.';
  });
};
$('save').onsubmit = e => {
  e.preventDefault();
  run('Playing chess…', async () => {
    const { games, url, warning } = await db.put($('key').value.trim(), $('value').value);
    draw(games[0]);
    const link = document.createElement('a');
    Object.assign(link, { href: url, target: '_blank', rel: 'noopener', textContent: 'See it on Lichess' });
    $('info').replaceChildren(`${games.length} ${games.length === 1 ? 'game' : 'games'}, ${games.flat().length} moves, encrypted. `, link);
    await refresh();
    return warning ?? 'Saved, and Lichess returned the same moves.';
  });
};
$('refresh').onclick = () => run('Replaying the games…', async () => { await refresh(); return 'Up to date.'; });
async function signOut() {
  db.lock(); show('signin');
  return await auth.signOut() ? '' : ' Lichess did not confirm the sign-out, so remove WWDB at lichess.org/account/oauth/token.';
}
$('out').onclick = () => run('Signing out…', async () => 'Signed out. Your games are still on Lichess.' + await signOut());
let armed = 0;
const disarm = () => { clearTimeout(armed); armed = 0; $('erase').textContent = 'Delete all games'; };
$('erase').onclick = () => {
  if (!armed) { armed = setTimeout(disarm, 5000); $('erase').textContent = 'Press again to confirm'; return; }
  disarm();
  run('Deleting every WWDB game…', async () => { const left = await db.erase(); return `All games deleted. Lichess has no way for apps to delete a study, so remove the empty ones yourself: ${left.join(' ')}` + await signOut(); });
};

run('', async () => {
  const search = location.search;
  if (search) history.replaceState(null, '', '/'); // keep the login code out of the address bar and history
  if (await auth.finish(search)) { show('unlock'); $('pass').focus(); return 'Signed in to Lichess.'; }
});
