// The rules each page gives the browser (its Content Security Policy). Only what is on the page itself
// may load, and nothing may be sent anywhere that isn't listed here. A page's own inline code is allowed by its hash.
import { createHash } from 'node:crypto';

// Google's login library, as https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid asks.
// That page leaves out the address its sign-out uses, which is oauth2.googleapis.com. Blocking it would leave tokens valid.
const GSI = 'https://accounts.google.com/gsi/';
export const GOOGLE_LOGIN = { script: [`${GSI}client`], style: [`${GSI}style`], frame: [GSI], connect: [GSI, 'https://oauth2.googleapis.com/revoke'] };

const hashes = (html, tag) => [...html.matchAll(new RegExp(`<${tag}(?![^>]*\\ssrc=)[^>]*>([^]*?)</${tag}>`, 'g'))]
  .map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);

export function pageRules(html, { script = [], style = [], frame = [], connect = [] } = {}) {
  return [
    "default-src 'none'",
    ['script-src', "'self'", ...hashes(html, 'script'), ...script].join(' '),
    ['style-src', "'self'", ...hashes(html, 'style'), ...style].join(' '),
    'img-src data:',
    ['connect-src', "'self'", ...connect].join(' '),
    ...(frame.length ? [['frame-src', ...frame].join(' ')] : []),
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
