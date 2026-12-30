// Trello login in the browser. Trello sends the token back in the address, after the #.
// Trello has no `state` value to prove a login started here, so a random one goes in the return address.
export const SCOPES = 'read,write'; // `write` covers deleting boards. `account` would add the email address
const PENDING = 'wwdb-trello-login';
const HOUR = 3_600_000, MARGIN = 60_000;
const SAFE = /^[\w-]+$/; // these go inside a quoted header

const random = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

export class TrelloAuth {
  #key; #redirect; #fetch; #storage; #now; #token = null; #ends = 0;
  constructor({ key, redirect, fetch: f = globalThis.fetch.bind(globalThis), storage = globalThis.sessionStorage, now = () => Date.now() }) {
    this.#key = key; this.#redirect = redirect; this.#fetch = f; this.#storage = storage; this.#now = now;
  }
  token() { return this.#token && this.#now() < this.#ends ? { key: this.#key, token: this.#token } : null; }

  // Returns the Trello page to send the user to. Only the one-time value is stored, never a token.
  begin() {
    if (!SAFE.test(this.#key ?? '')) throw new Error('Enter your Trello API key.');
    const state = random(), back = new URL(this.#redirect);
    back.searchParams.set('state', state);
    this.#storage.setItem(PENDING, state);
    return `https://trello.com/1/authorize?${new URLSearchParams({
      key: this.#key, scope: SCOPES, expiration: '1hour', response_type: 'token', callback_method: 'fragment', return_url: back.href,
    })}`;
  }

  // Call when the page loads. Returns true if this load finished a login.
  // The page must then clear its address with history.replaceState, because the token is in it.
  finish(search, hash) {
    const q = new URLSearchParams(hash.replace(/^#/, ''));
    if (!q.has('token') && !q.has('error')) return false;
    const pending = this.#storage.getItem(PENDING);
    this.#storage.removeItem(PENDING);
    if (!pending || new URLSearchParams(search).get('state') !== pending) throw new Error('This login did not start here. Sign in again.');
    if (!q.get('token')) throw new Error('Login was cancelled.');
    if (!SAFE.test(q.get('token'))) throw new Error('Trello login failed. Sign in again.');
    this.#token = q.get('token'); this.#ends = this.#now() + HOUR - MARGIN;
    return true;
  }

  // Returns false if Trello did not confirm, so the user can revoke it by hand.
  // Trello only accepts this request with the token in the address.
  async signOut() {
    const token = this.#token;
    this.#token = null;
    if (!token) return false;
    try {
      return (await this.#fetch(`https://api.trello.com/1/tokens/${token}/`, {
        method: 'DELETE', referrerPolicy: 'no-referrer', headers: { Authorization: `OAuth oauth_consumer_key="${this.#key}", oauth_token="${token}"` },
      })).ok;
    } catch { return false; }
  }
}
