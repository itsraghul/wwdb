// The product site. Everything runs in this page: it makes no requests to any platform.
import { DISGUISES, FILES, openDemo, pretendPlatform, wait } from './disguises.js';
import { FORMATS } from '../wwdb/try-it.js';
import { draw } from '../wwdb/drawings.js';
import { PLATFORMS } from '../wwdb/platforms.js';
import { duration } from '../wwdb/leaderboard.js';
import { el } from '../wwdb/dom.js';
import { Raid } from '../../src/raid.js';

const $ = id => document.getElementById(id);
const still = matchMedia('(prefers-reduced-motion: reduce)');
const record = $('record'), stage = $('stage');

// ---------- the hero ----------
const demo = openDemo();
let pick = 'chess', data = null, whole = null, turn = 0;

// Plays a game from the first move to the last, unless the visitor takes over.
function replay() {
  const slider = stage.querySelector('input[type=range]');
  if (!slider || still.matches) return;
  const end = Number(slider.max), mine = turn, began = performance.now();
  let stopped = false;
  const show = n => { slider.value = n; slider.dispatchEvent(new Event('input')); };
  for (const type of ['pointerdown', 'keydown']) slider.addEventListener(type, () => { stopped = true; }, { once: true });
  const step = now => {
    if (stopped || mine !== turn) return;
    const n = Math.min(end, Math.floor((now - began) / 1800 * end));
    if (n !== Number(slider.value)) show(n);
    if (n < end) requestAnimationFrame(step);
  };
  show(0);
  requestAnimationFrame(step);
}

async function read(said = '') {
  const mine = turn;
  let text, ok = true;
  try { text = await (await demo).find(pick, data); } catch { ok = false; }
  if (mine !== turn) return;
  $('receipt').classList.toggle('refused', !ok);
  $('back').textContent = ok ? `Reads back: ${text || '(nothing yet)'}` : `${said} WWDB noticed and refuses to read it.`;
  $('cost').textContent = ok ? `${FORMATS[pick].cost(data)}.` : 'Damaged data gives an error, never a wrong customer.';
  $('break').textContent = ok ? 'Break it' : 'Put it back';
}

async function save(play = true) {
  const mine = ++turn, text = record.value, { lock, hide } = await demo;
  const locked = await lock(text);
  if (mine !== turn) return;
  data = whole = hide(pick, locked);
  stage.replaceChildren(draw(pick, data));
  $('step-text').textContent = text || '(nothing yet)';
  $('step-lock').textContent = [...locked].map(b => b.toString(16).padStart(2, '0')).join(' ');
  $('step-hide').textContent = DISGUISES[pick].words(data).slice(0, 28).join(', ');
  if (play) replay();
  await read();
}

function toggleBreak() {
  if (!whole) return;
  turn++;
  if (data !== whole) { data = whole; stage.replaceChildren(draw(pick, data)); return read(); }
  const { data: changed, said, marks } = DISGUISES[pick].meddle(whole);
  data = changed;
  stage.replaceChildren(draw(pick, data));
  if (marks) {
    const all = stage.querySelectorAll(marks[0]);
    for (const at of marks[1]) all[at]?.classList.add('touched');
    all[marks[1][0]]?.scrollIntoView({ block: 'nearest', container: 'nearest' });
  }
  return read(said);
}

let typing;
record.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(save, 250, false); plugIn(); });
$('again').addEventListener('click', () => save());
$('break').addEventListener('click', toggleBreak);
$('tray').addEventListener('change', e => {
  pick = e.target.value;
  document.body.dataset.pick = pick;
  $('as').textContent = DISGUISES[pick].as;
  save();
});

// ---------- how slow ----------
const limits = new Map();
$('file').append(...FILES.map((f, i) => el('option', { value: i, selected: i === 1 }, f.name)));
function showWait() {
  const { ms, start } = wait(FILES[$('file').value].bytes, limits.get($('on').value), Date.now());
  $('takes').textContent = `${duration(ms)}.`;
  $('since').textContent = start ? `To finish today, you’d have had to start in ${start}.` : 'That one is almost usable. Sorry.';
}
Promise.all(PLATFORMS.map(async p => limits.set(p.id, (await p.load()).limits.dailyBytes))).then(() => {
  $('on').append(...PLATFORMS.map(p => el('option', { value: p.id, selected: p.id === 'youtube' }, p.name)));
  $('file').addEventListener('change', showWait);
  $('on').addEventListener('change', showWait);
  showWait();
});

// ---------- the plugs ----------
const sockets = ['lichess', 'trello', 'calendar'].map(id => {
  const { name, code } = PLATFORMS.find(p => p.id === id);
  return { name, code, limits: { recordBytes: 4096 }, store: pretendPlatform(), out: false };
});
const raid = new Raid({ platforms: () => sockets.map(s => ({ ...s, db: s.out ? null : s.store })) });
let plugging = Promise.resolve();
const PLUG = '<svg viewBox="0 0 120 150" aria-hidden="true"><rect class="wall" x="14" y="4" width="92" height="58" rx="16"/><path class="holes" d="M44 24v18M76 24v18"/><g class="plug"><path class="cord" d="M60 122v40"/><path class="pins" d="M44 46v26M76 46v26"/><path class="head" d="M28 70h64v22a32 32 0 0 1-64 0z"/></g></svg>';
$('sockets').append(...sockets.map(s => {
  const button = el('button', { type: 'button', 'aria-pressed': 'false' });
  button.innerHTML = PLUG; // fixed markup from this file, never anything typed
  button.append(el('b', {}, s.name), el('span', {}, 'Plugged in'));
  button.addEventListener('click', () => {
    s.out = !s.out;
    button.setAttribute('aria-pressed', String(s.out));
    button.lastChild.textContent = s.out ? 'Unplugged' : 'Plugged in';
    plugging = plugging.then(checkPlugs);
  });
  return button;
}));
async function checkPlugs() {
  const out = sockets.filter(s => s.out).length, alive = $('alive');
  try {
    const { value } = await raid.get('customer');
    alive.textContent = out ? `Still here: ${value}. Rebuilt from the other two.` : `All three plugged in: ${value}.`;
    alive.classList.remove('gone');
  } catch {
    alive.textContent = `${out === 3 ? 'Nothing left' : 'One piece left'}, so no customer. WWDB says so instead of guessing. Plug one back in.`;
    alive.classList.add('gone');
  }
}
// The record can only be saved while every plug is in, so a new name waits until then.
function plugIn() {
  plugging = plugging.then(async () => {
    if (sockets.every(s => !s.out)) await raid.put('customer', record.value || '(nothing yet)', { mode: 'parity', on: sockets.map(s => s.code) });
    await checkPlugs();
  });
}

// ---------- what works ----------
$('real').append(...PLATFORMS.flatMap(p => [el('dt', {}, p.name), el('dd', {}, p.unavailable ?? 'Written, not tried yet.')]));

plugIn();
save();
