// Lichess login in the browser (OAuth with PKCE, no app registration).
// Lichess tokens last about a year, so this one stays in memory and is revoked on sign-out.
const SITE = 'https://lichess.org';
export const SCOPES = 'study:read study:write';
const CLIENT_ID = 'worlds-worst-database'; // any unique name works; it isn't a secret
const PENDING = 'wwdb-lichess-login';

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export class LichessAuth {
  #token = null; #fetch; #storage; #redirect;
  constructor({ redirect, fetch: f = globalThis.fetch.bind(globalThis), storage = globalThis.sessionStorage }) {
    this.#redirect = redirect; this.#fetch = f; this.#storage = storage;
  }
  token() { return this.#token; }

  // Returns the Lichess page to send the user to. Only the one-time login codes are stored, never a token.
  async begin() {
    const verifier = random(), state = random();
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    this.#storage.setItem(PENDING, JSON.stringify({ verifier, state }));
    return `${SITE}/oauth?${new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: this.#redirect, scope: SCOPES,
      code_challenge_method: 'S256', code_challenge: challenge, state,
    })}`;
  }

  // Call when the page loads. Returns true if this load finished a login.
  async finish(search) {
    const q = new URLSearchParams(search);
    if (!q.has('code') && !q.has('error')) return false;
    const pending = JSON.parse(this.#storage.getItem(PENDING) ?? 'null');
    this.#storage.removeItem(PENDING);
    if (!pending || q.get('state') !== pending.state) throw new Error('This login did not start here. Sign in again.');
    if (q.has('error')) throw new Error(q.get('error') === 'access_denied' ? 'Login was cancelled.' : 'Lichess login failed.');
    const r = await this.#fetch(`${SITE}/api/token`, { method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', code: q.get('code'), code_verifier: pending.verifier,
      redirect_uri: this.#redirect, client_id: CLIENT_ID,
    }) });
    if (!r.ok) throw new Error('Lichess login failed. Sign in again.');
    this.#token = (await r.json()).access_token;
    return true;
  }

  // Returns false if Lichess did not confirm, so the user can revoke it by hand.
  async signOut() {
    const token = this.#token;
    this.#token = null;
    if (!token) return true;
    try { return (await this.#fetch(`${SITE}/api/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })).ok; }
    catch { return false; }
  }
}
