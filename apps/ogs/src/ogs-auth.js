// OGS login in the browser: OAuth with PKCE for a "public" app, which has a client ID and no secret.
// OGS tokens last 30 days, so this one stays in memory and is revoked on sign-out. The refresh token is dropped.
const SITE = 'https://online-go.com/oauth2';
export const SCOPES = 'read write'; // OGS has nothing narrower than "write"
const PENDING = 'wwdb-ogs-login', MARGIN = 60_000;

const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export class OgsAuth {
  #client; #redirect; #fetch; #storage; #now; #token = null; #ends = 0;
  // `redirect` must match an address registered with OGS exactly.
  constructor({ clientId, redirect, fetch: f = globalThis.fetch.bind(globalThis), storage = globalThis.sessionStorage, now = () => Date.now() }) {
    this.#client = clientId; this.#redirect = redirect; this.#fetch = f; this.#storage = storage; this.#now = now;
  }
  token() { return this.#token && this.#now() < this.#ends ? this.#token : null; }

  // Returns the OGS page to send the user to. Only the one-time login codes are stored, never a token.
  async begin() {
    if (!this.#client) throw new Error('Enter your OGS client ID.');
    const verifier = random(), state = random();
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    this.#storage.setItem(PENDING, JSON.stringify({ verifier, state }));
    return `${SITE}/authorize/?${new URLSearchParams({
      response_type: 'code', client_id: this.#client, redirect_uri: this.#redirect, scope: SCOPES,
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
    if (!q.has('code')) throw new Error('Login was cancelled.');
    const r = await this.#fetch(`${SITE}/token/`, { method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', code: q.get('code'), code_verifier: pending.verifier,
      redirect_uri: this.#redirect, client_id: this.#client,
    }) });
    const answer = r.ok ? await r.json().catch(() => null) : null;
    if (!answer?.access_token) throw new Error('OGS login failed. Sign in again.');
    if (answer.scope !== undefined && !SCOPES.split(' ').every(s => answer.scope.split(' ').includes(s))) throw new Error('WWDB needs permission to read and write your OGS library. Sign in again.');
    this.#token = answer.access_token; this.#ends = this.#now() + (Number(answer.expires_in) || 3600) * 1000 - MARGIN;
    return true;
  }

  // Returns false if OGS did not confirm, so the user can revoke it by hand.
  async signOut() {
    const token = this.#token;
    this.#token = null;
    if (!token) return true;
    try { return (await this.#fetch(`${SITE}/revoke_token/`, { method: 'POST', body: new URLSearchParams({ token, client_id: this.#client }) })).ok; }
    catch { return false; }
  }
}
