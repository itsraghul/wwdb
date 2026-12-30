// The RAID part of the page: one record on several platforms, and a button that pulls a plug.
import { Raid, overview, PREFIX, PARITY_PLATFORMS } from '../../src/raid.js';
import { el, plural, pressTwice } from './dom.js';

const NOTES = 60; // about how many bytes of each piece hold WWDB's own notes and the key
const MODES = {
  mirror: 'The whole record goes to every platform you tick. Any one of them can give it back.',
  parity: `The record is cut in two, and a third platform gets the difference. Any two of the three can rebuild it, and none of them holds all of it. Tick exactly ${PARITY_PLATFORMS}.`,
};
const STATES = { good: 'fine', old: 'has another version', gone: 'missing or broken', broken: 'broken', away: 'not connected' };
export const isPiece = row => Boolean(row.key?.startsWith(PREFIX));
export const pieceName = key => `RAID record “${key.slice(PREFIX.length)}”, one piece`;
const show = value => typeof value === 'string' ? value : JSON.stringify(value);

// links: the page's platforms. The rest are the page's own helpers.
export function startRaid({ $, links, run, refresh, forget, renderAll, say, now }) {
  const open = () => links.filter(l => l.open), usable = l => l.open && !l.pulled;
  const raid = new Raid({ now, platforms: () => links.map(l => ({ code: l.p.code, name: l.p.name, limits: l.limits, db: usable(l) ? l.db : null })) });
  const records = () => overview(links.map(l => ({ code: l.p.code, name: l.p.name, rows: usable(l) ? l.rows : null })));
  let ticked = null; // null until the user chooses, so the first three platforms are ticked

  const picks = () => open().filter(l => ticked ? ticked.has(l.p.id) : open().indexOf(l) < PARITY_PLATFORMS);
  // Reads the lists again after a change, on the platforms it could have touched.
  async function reread(key, extra = [], saved = false) {
    for (const l of open().filter(l => usable(l) && (extra.includes(l) || l.rows?.some(r => r.key === PREFIX + key || r.error)))) await refresh(l, saved && extra.includes(l) ? PREFIX + key : undefined).catch(e => { l.listError = e.message; });
    renderAll();
  }
  // Pieces that are deleted on purpose don't count as lost on the leaderboard.
  const dropped = (key, kept = []) => { for (const l of open()) for (const r of l.rows ?? []) if (r.key === PREFIX + key && !kept.includes(l)) forget(l, r.title); };
  const change = (message, key, job, extra, saved) => run(message, async () => { try { return await job(); } finally { await reread(key, extra, saved); } });

  $('raid-save').addEventListener('submit', e => {
    e.preventDefault();
    const key = $('raid-key').value.trim(), value = $('raid-value').value, mode = $('raid-mode').value, on = picks();
    if (!key) { say('Enter a key.', true); return $('raid-key').focus(); }
    change(`Saving to ${plural(on.length, ['platform', 'platforms'])}…`, key, async () => {
      const { warning } = await raid.put(key, value, { mode, on: on.map(l => l.p.code) });
      dropped(key, on);
      return warning ?? `Saved ${key} on ${on.map(l => l.p.name).join(', ')}. Pull a plug to test it.`;
    }, on, true);
  });
  $('raid-mode').addEventListener('change', render);

  const alive = () => { const all = records(), good = all.filter(r => !r.error).length; return all.length ? `${good} of ${plural(all.length, ['RAID record', 'RAID records'])} can still be read.` : 'There are no RAID records yet.'; };
  const pull = link => run(`Pulling the plug on ${link.p.name}…`, async () => { const before = records().length; link.pulled = true; renderAll(); const after = records().length; return `${link.p.name} is unplugged. ${alive()}${after < before ? ` ${before - after} can’t be found at all any more.` : ''}`; });
  const plug = link => run(`Plugging ${link.p.name} back in…`, async () => { link.pulled = false; await refresh(link).finally(renderAll); return `${link.p.name} is back. ${alive()}`; });

  function rowOf(r) {
    const repairable = !r.error && !r.whole && r.pieces.every(p => p.state !== 'away'), press = (kind, label, job) => el('button', { type: 'button', 'data-act': true, 'data-key': `raid-${kind}-${r.key}`, 'aria-label': `${label} ${r.key}`, onclick: job }, label);
    return el('li', {}, el('b', {}, r.key),
      r.error ? el('p', { class: 'broken' }, r.error) : el('span', {}, show(r.value)),
      r.pieces.length > 0 && el('p', { class: 'help' }, `${r.mode ? `${r.mode === 'mirror' ? 'Mirror' : 'Parity'}. ` : ''}${r.pieces.map(p => `${p.name}: ${STATES[p.state]}`).join('. ')}.`),
      r.newer && el('p', { class: 'help' }, 'A later save did not finish, so this is the version before it.'),
      el('div', { class: 'buttons' },
        press('read', 'Read', () => change(`Reading ${r.key}…`, r.key, async () => {
          const got = await raid.get(r.key);
          if (!got) throw new Error(`No platform has ${r.key} any more.`);
          const lost = got.pieces.filter(p => p.state !== 'good');
          return `${r.key} is: ${show(got.value)}${lost.length ? ` (rebuilt without ${lost.map(p => p.name).join(' and ')})` : ''}`;
        })),
        repairable && press('repair', 'Repair', () => change(`Repairing ${r.key}…`, r.key, async () => { const did = await raid.repair(r.key); return did.length ? `Repaired ${r.key} on ${did.join(' and ')}.` : `${r.key} is already whole.`; }, open())),
        pressTwice('Delete', () => say(`Press the button again to delete ${r.key} from every platform.`), () => change(`Deleting ${r.key}…`, r.key, async () => { await raid.delete(r.key); dropped(r.key); return `Deleted ${r.key} from every platform.`; }), { 'data-key': `raid-delete-${r.key}`, 'aria-label': `Delete ${r.key}` })));
  }
  function render() {
    const now = open(), mode = $('raid-mode').value;
    $('raid').hidden = now.length < 2;
    if (now.length < 2) { ticked = null; return; }
    $('raid-mode-help').textContent = MODES[mode];
    $('raid-on').replaceChildren(...now.map(l => {
      const box = el('input', { type: 'checkbox', id: `raid-on-${l.p.id}`, 'data-act': true, 'data-key': `raid-on-${l.p.id}`, checked: picks().includes(l), disabled: l.pulled });
      box.addEventListener('change', () => { ticked = new Set(picks().map(l => l.p.id)); box.checked ? ticked.add(l.p.id) : ticked.delete(l.p.id); limit(); });
      return el('label', { class: 'tick' }, box, el('span', {}, el('b', {}, l.p.name), l.pulled ? 'Unplugged' : ''));
    }));
    limit();
    const rows = records();
    $('raid-rows').replaceChildren(...rows.length ? rows.map(rowOf) : [el('li', {}, 'No RAID records yet.')]);
    const holding = now.filter(l => usable(l) && rows.some(r => r.pieces.some(p => p.code === l.p.code && p.state === 'good')));
    $('raid-chaos').replaceChildren(
      el('button', { type: 'button', class: 'main', 'data-act': true, 'data-key': 'chaos', onclick: () => {
        const from = holding.length ? holding : now.filter(usable);
        if (!from.length) return say('Every plug is already out.', true);
        pull(from[Math.floor(Math.random() * from.length)]);
      } }, 'Pull a random plug'),
      ...now.filter(l => l.pulled).map(l => el('button', { type: 'button', 'data-act': true, 'data-key': `plug-${l.p.id}`, onclick: () => plug(l) }, `Plug ${l.p.name} back in`)));
  }
  function limit() {
    const least = picks().toSorted((a, b) => a.limits.recordBytes - b.limits.recordBytes)[0];
    const room = least && Math.max(0, least.limits.recordBytes - NOTES), parity = $('raid-mode').value === 'parity';
    $('raid-limit').textContent = least ? `Room for roughly ${plural(Math.floor(parity ? room * 1.5 : room), ['byte', 'bytes'])}. ${least.p.name} takes the least.` : 'Tick the platforms to use.';
  }
  return { render };
}
