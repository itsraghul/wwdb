// Real logins. Lichess and Trello open in a popup, because leaving this page would lose
// the logins and keys it holds in memory. Google brings its own popup.
import { GoogleAuth } from '../../src/google-auth.js';

const TIMEOUT = 10 * 60_000;
export const redirect = () => `${location.origin}/callback.html`;

// The random `state` a login was started with, also when it sits inside the return address.
export function stateOf(address) {
  const q = new URL(address).searchParams;
  if (q.has('state')) return q.get('state');
  const back = q.get('return_url');
  try { return back && new URL(back).searchParams.get('state'); } catch { return null; }
}
export const answers = (state, { search = '', hash = '' }) => {
  if (!state) return true;
  const given = new URLSearchParams(search).get('state') ?? new URLSearchParams(hash.replace(/^#/, '')).get('state');
  return given === null || given === state;
};

// Call from a click, or the browser blocks the popup. `cancelled` rejects if the user gives up.
// Closing the popup can't be noticed: a login page may cut its link to this one, and then it always looks closed.
export async function popupLogin(auth, name, cancelled) {
  const popup = window.open('', '_blank', 'popup,width=520,height=720');
  if (!popup) throw new Error('Your browser blocked the login window. Allow popups for this page and try again.');
  const channel = new BroadcastChannel('wwdb-login');
  let timer;
  try {
    const address = await auth.begin(), state = stateOf(address);
    const back = new Promise((resolve, reject) => {
      channel.onmessage = ({ data }) => { if (answers(state, data)) resolve(data); }; // another tab's login is not ours
      timer = setTimeout(() => reject(new Error(`The ${name} login took too long. Try again.`)), TIMEOUT);
    });
    popup.location.replace(address);
    const { search, hash } = await Promise.race([back, cancelled]);
    if (!await auth.finish(search, hash)) throw new Error(`The ${name} login did not finish. Try again.`);
  } catch (e) { try { popup.close(); } catch {} throw e; }
  finally { clearTimeout(timer); channel.close(); }
}

// A token the user made on the platform and pasted here. Kept in memory only.
// `options` is what the connector needs besides the token.
export class PastedToken {
  #token;
  constructor(token, options = {}) { this.#token = token; this.options = options; }
  token() { return this.#token; }
  async signOut() { this.#token = null; return false; } // only the user can end it, on the platform's own page
}

// Splits the chosen platforms into logins. All Google platforms share one. Pasted tokens go last, because they need
// no popup, and a popup only opens right after a click.
export function loginSteps(platforms) {
  const steps = [];
  for (const p of platforms) {
    const step = steps.find(s => s.group === p.group);
    if (step) step.platforms.push(p); else steps.push({ group: p.group, name: p.group === 'google' ? 'Google' : p.name, pasted: Boolean(p.pasted), platforms: [p] });
  }
  return steps.sort((a, b) => a.pasted - b.pasted);
}

export async function makeAuth(step, { googleId, trelloKey, ogsId, todoistToken, githubRepo, githubToken }) {
  if (step.group === 'google') {
    const scopes = step.platforms.map(p => p.scope());
    if (scopes.some(s => !s)) throw new Error('This Google permission is not set up in WWDB yet.');
    return new GoogleAuth(googleId, [...new Set(scopes)].join(' ')); // Sheets, Forms, Slides and Drive share one
  }
  if (step.group === 'todoist') return new PastedToken(todoistToken);
  if (step.group === 'github') return new PastedToken(githubToken, { repo: githubRepo });
  if (step.group === 'trello') return new (await import('../trello/src/trello-auth.js')).TrelloAuth({ key: trelloKey, redirect: redirect() });
  if (step.group === 'ogs') return new (await import('../ogs/src/ogs-auth.js')).OgsAuth({ clientId: ogsId, redirect: redirect() });
  if (step.group !== 'lichess') throw new Error(`${step.name} has no login in WWDB yet.`);
  return new (await import('../lichess/src/lichess-auth.js')).LichessAuth({ redirect: redirect() });
}
export const signIn = (step, auth, cancelled) => step.group === 'google'
  ? Promise.race([auth.signIn(), cancelled]) : popupLogin(auth, step.name, cancelled);
export const warmGoogle = () => GoogleAuth.preload().catch(() => {}); // ready before the click, so the popup isn't blocked
