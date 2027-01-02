// Google login in the browser. The token lives in memory only and lasts about an hour.
export const SCOPES = {
  sheets: 'https://www.googleapis.com/auth/drive.file',
  forms: 'https://www.googleapis.com/auth/drive.file', // the same permission, so each connector looks only for its own type of file
  slides: 'https://www.googleapis.com/auth/drive.file',
  drive: 'https://www.googleapis.com/auth/drive.file',
  youtube: 'https://www.googleapis.com/auth/youtube',
  calendar: 'https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.calendarlist.readonly', // the first can't list calendars
};

let library;
const loadLibrary = () => library ??= new Promise((resolve, reject) => {
  if (globalThis.google?.accounts?.oauth2) return resolve();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.onload = resolve;
  s.onerror = () => { library = undefined; reject(new Error('Could not load Google login. Check your connection or ad blocker.')); };
  document.head.append(s);
});

export class GoogleAuth {
  #token = null;
  #expires = 0;
  // `scope` is one or more permissions separated by spaces.
  constructor(clientId, scope = SCOPES.sheets) { this.clientId = clientId; this.scope = scope; }
  static preload = loadLibrary;

  // Call from a click, because it opens a popup.
  async signIn() {
    await loadLibrary();
    const r = await new Promise((resolve, reject) => {
      google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: this.scope,
        callback: r => r.error ? reject(new Error(r.error_description || r.error)) : resolve(r),
        error_callback: e => reject(new Error(e.type === 'popup_closed' ? 'Login was closed before it finished.'
          : e.type === 'popup_failed_to_open' ? 'Your browser blocked the login popup.' : 'Google login failed.')),
      }).requestAccessToken();
    });
    if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...this.scope.split(' '))) throw new Error('WWDB needs every permission it asked for. Connect again and leave the boxes ticked.');
    this.#token = r.access_token;
    this.#expires = Date.now() + (Number(r.expires_in) - 60) * 1000;
  }
  token() { return Date.now() < this.#expires ? this.#token : null; }
  // Google ends every permission this app holds for the account, so its other Google platforms are signed out too.
  async signOut() {
    const t = this.#token;
    this.#token = null;
    this.#expires = 0;
    if (t) await new Promise(done => google.accounts.oauth2.revoke(t, done));
  }
}
