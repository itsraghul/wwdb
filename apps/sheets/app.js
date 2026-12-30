import { GoogleAuth } from '../../src/google-auth.js';
import { SheetsBackend } from './src/sheets-backend.js';

const $ = id => document.getElementById(id);
let auth, db;
const store = { get: () => { try { return localStorage.getItem('wwdb-client') ?? ''; } catch { return ''; } }, set: v => { try { localStorage.setItem('wwdb-client', v); } catch {} } };
$('client').value = store.get(); // the client ID is public, not a secret
GoogleAuth.preload().catch(() => {}); // ready before the click, so the popup isn't blocked

function say(message, bad = false) { $('status').textContent = message; $('status').classList.toggle('bad', bad); }
function show(connected) { $('login').hidden = connected; $('db').hidden = !connected; }
async function run(message, job) {
  const buttons = [...document.querySelectorAll('button')];
  buttons.forEach(b => b.disabled = true);
  say(message);
  try { say(await job() ?? ''); }
  catch (e) { say(e.message, true); if (e.code === 'auth') show(false); }
  finally { document.querySelectorAll('button').forEach(b => b.disabled = false); }
}
async function refresh() {
  const rows = await db.list();
  $('rows').replaceChildren(...rows.map(r => {
    const li = document.createElement('li'), b = document.createElement('b');
    b.textContent = r.key ?? r.title;
    li.append(b, r.error ?? (typeof r.value === 'string' ? r.value : JSON.stringify(r.value)));
    if (!r.error) {
      const del = document.createElement('button');
      del.textContent = 'Delete';
      del.onclick = () => run('Deleting…', async () => { await db.delete(r.key); await refresh(); return 'Deleted.'; });
      li.append(document.createElement('br'), del);
    }
    return li;
  }));
  if (!rows.length) $('rows').textContent = 'No records yet.';
}

$('login').onsubmit = e => {
  e.preventDefault();
  run('Connecting…', async () => {
    const id = $('client').value.trim();
    auth = new GoogleAuth(id);
    await auth.signIn();
    store.set(id);
    const next = new SheetsBackend({ getToken: () => auth.token() });
    await next.connect($('pass').value);
    db = next;
    $('pass').value = '';
    $('link').href = db.url;
    await refresh();
    show(true);
    return 'Connected.';
  });
};
$('save').onsubmit = e => {
  e.preventDefault();
  run('Painting…', async () => {
    const { pixels } = await db.put($('key').value.trim(), $('value').value);
    $('art').style.gridTemplateColumns = `repeat(${pixels.columns},1fr)`;
    $('art').replaceChildren(...pixels.cells.map(c => { const i = document.createElement('i'); i.style.background = `rgb(${c})`; return i; }));
    $('info').textContent = `${pixels.cells.length} cells, encrypted.`;
    await refresh();
    return 'Saved to Google Sheets.';
  });
};
$('refresh').onclick = () => run('Reading the pictures…', async () => { await refresh(); return 'Up to date.'; });
$('out').onclick = () => run('Disconnecting…', async () => { db.lock(); await auth.signOut(); show(false); return 'Disconnected. The spreadsheet is still in your Drive.'; });
let armed = 0;
$('bin').onclick = () => {
  if (!armed) { armed = setTimeout(() => { armed = 0; $('bin').textContent = 'Move database to Drive bin'; }, 5000); $('bin').textContent = 'Press again to confirm'; return; }
  clearTimeout(armed); armed = 0; $('bin').textContent = 'Move database to Drive bin';
  run('Moving to the bin…', async () => { await db.trash(); await auth.signOut(); show(false); return 'Moved to your Drive bin and disconnected.'; });
};
