// The Google Slides connector: one presentation per record, two bytes in each shape.
// The data is each shape's type, fill colour and place. The protocol is in src/connector.js.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, isOurs, SIZE } from '../../../src/codecs/shapes.js';

const SLIDES = 'https://slides.googleapis.com/v1/presentations';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
// Only presentations. The Sheets and Forms connectors share this permission, so their files would be listed too.
const OURS = "mimeType = 'application/vnd.google-apps.presentation' and trashed = false";
const LOOKS = 6; // tries at getting the same list twice
// Everything that can hold something a person added. Anything without a `shape` is a picture, a table and so on.
const ELEMENTS = 'pageElements(objectId,title,description,transform,elementGroup,shape(shapeType,placeholder,text,shapeProperties.shapeBackgroundFill))';
const READ = `slides(${ELEMENTS})`;
const LOOK = `slides(${ELEMENTS},pageProperties.pageBackgroundFill,slideProperties.notesPage.pageElements.shape.text),comments`;
const EMU = { EMU: 12_700, PT: 1 }; // how many make one point

// recordBytes: encryption adds 29 and the format 4, so a full record is 273 shapes on 12 slides, sent as one batch of
// 559 requests. Google gives no limit for either, so this is a guess that leaves people a deck they can still open.
// dailyBytes: the WWDB limit for every platform. Google allows 60 writes a minute, and a save needs only three,
// whatever its size.
// totalBytes: Google gives no limit on how many presentations an account may hold. This keeps it to a few hundred.
export const LIMITS = { recordBytes: 512, dailyBytes: 4096, totalBytes: 16 * 1024 };

export class SlidesBackend extends PieceConnector {
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'slides'; }
  get title() { return 'Google Slides'; }
  get limits() { return LIMITS; }
  get url() { return 'https://docs.google.com/presentation/'; }
  link(c) { return `https://docs.google.com/presentation/d/${c.id}/edit`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }

  async containers() {
    let { found, pages } = await this.#list();
    // If another window bins a deck between two pages, the rest can move up and one gets skipped, so a saved record
    // would look deleted. A list of several pages counts only once it comes back the same twice.
    for (let looks = 1; pages > 1; looks++) {
      if (looks === LOOKS) throw new WwdbError(this.platform, 'Your list of presentations kept changing, so nothing was touched. Try again.');
      const again = await this.#list();
      if (again.pages === 1 || sameList(again.found, found)) { found = again.found; break; }
      ({ found, pages } = again);
    }
    if (found.some(f => /^WWDB /.test(f.name) && typeof f.ownedByMe !== 'boolean')) throw new WwdbError(this.platform, 'Google Drive did not say who owns a WWDB presentation, so nothing was touched.');
    return found.filter(f => f.ownedByMe).map(({ id, name }) => ({ id, name }));
  }

  async create(name) {
    const made = await this.#send(SLIDES, { title: name });
    return { id: made.presentationId, name, first: (made.slides ?? []).map(s => s.objectId) };
  }

  async fill(c, bytes, done) {
    // Google doesn't say that the title becomes the name in Drive. Without its name, a leftover deck could never be swept up.
    if ((await this.call(`${DRIVE}/${c.id}?fields=name`)).name !== c.name) await this.rename(c, c.name);
    const slides = encode(bytes), count = slides.flat().length;
    // Google applies all of these or none, in order. A deck may not be allowed to be empty, so its first slide goes last.
    await this.#send(`${SLIDES}/${c.id}:batchUpdate`, { requests: [
      ...slides.flatMap((shapes, n) => [{ createSlide: { objectId: `wwdb_${n}` } }, ...shapes.flatMap((s, i) => toRequests(s, `wwdb_${n}`, `wwdb_${n}_${i}`))]),
      ...c.first.map(objectId => ({ deleteObject: { objectId } })),
    ] });
    done(count, count);
  }

  async read(c) {
    const { slides = [] } = await this.call(`${SLIDES}/${c.id}?${new URLSearchParams({ fields: READ })}`);
    // A slide without shapes holds no data, such as the one that Google starts a deck with.
    return decode(slides.map(s => (s.pageElements ?? []).filter(e => !isBlank(e)).map(fromElement)).filter(shapes => shapes.length));
  }
  rename(c, name) { return this.#send(`${DRIVE}/${c.id}?fields=id,name`, { name }, 'PATCH'); }

  // Moves the presentation to the Drive bin, where Google keeps it for 30 days, unless the user added something to it.
  async remove(c) {
    if (await this.#onlyOurs(c)) await this.call(`${DRIVE}/${c.id}?fields=id`, { ...json({ trashed: true }, 'PATCH'), missingIsFine: true });
  }
  // Looks at every presentation before removing the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const c of containers) await this.#onlyOurs(c);
    await super.wipe(containers);
  }
  drawn(bytes) { return { slides: encode(bytes) }; }

  // Drive reports some rate limits as a 403.
  refusal(status, body) {
    if (status !== 403) return super.refusal(status, body);
    const why = [...body?.error?.errors ?? [], ...body?.error?.details ?? []].map(e => e.reason);
    const is = (...reasons) => reasons.some(r => why.includes(r));
    if (is('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) throw new WwdbError('auth', 'WWDB is missing the Google Drive permission. Connect again and leave the box ticked.');
    if (is('dailyLimitExceeded')) return 'spent';
    return is('rateLimitExceeded', 'userRateLimitExceeded') ? 'slow' : null;
  }

  // ---------- internals ----------
  async #list() {
    const found = [];
    // A page can be short or even empty while more follow. Only a missing token means the end.
    for (let pageToken, pages = 1; ; pages++) {
      const page = await this.call(`${DRIVE}?${new URLSearchParams({ q: OURS, fields: 'nextPageToken,incompleteSearch,files(id,name,ownedByMe)', pageSize: 1000, ...(pageToken && { pageToken }) })}`);
      if (page.incompleteSearch) throw new WwdbError(this.platform, 'Google Drive could not list every presentation, so nothing was touched. Try again.');
      found.push(...page.files ?? []);
      if (!(pageToken = page.nextPageToken)) return { found, pages };
    }
  }
  #send(url, body, method = 'POST') { return this.call(url, json(body, method)); }
  // True if WWDB made everything in the deck, moved or repainted shapes included. False if the deck is already gone.
  async #onlyOurs(c) {
    const deck = await this.call(`${SLIDES}/${c.id}?${new URLSearchParams({ commentsViewMode: 'COMMENTS_VIEW_MODE_DEFAULT_FOR_CURRENT_ACCESS', fields: LOOK })}`, { missingIsFine: true });
    const other = deck && added(deck);
    if (other) throw new WwdbError(this.platform, `The presentation "${c.name}" also holds something WWDB did not make, ${other}, so WWDB did not remove it. Copy it somewhere else, delete it from this presentation and try again.`);
    return Boolean(deck);
  }
}

// Google doesn't say what order it lists files in, so the order doesn't count.
const sameList = (a, b) => { const key = list => JSON.stringify(list.map(f => JSON.stringify(f)).sort()); return key(a) === key(b); };
const json = (body, method) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const toRequests = ({ type, fill, x, y }, pageObjectId, objectId) => {
  const [red, green, blue] = [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16) / 255), points = magnitude => ({ magnitude, unit: 'PT' });
  return [
    { createShape: { objectId, shapeType: type, elementProperties: {
      pageObjectId, size: { width: points(SIZE.width), height: points(SIZE.height) }, transform: { scaleX: 1, scaleY: 1, translateX: x, translateY: y, unit: 'PT' },
    } } },
    { updateShapeProperties: { objectId, fields: 'shapeBackgroundFill.solidFill.color', shapeProperties: { shapeBackgroundFill: { solidFill: { color: { rgbColor: { red, green, blue } } } } } } },
  ];
};

// Google may leave out a colour channel that is zero. A theme colour is never ours.
function hexOf(shape) {
  const { propertyState = 'RENDERED', solidFill } = shape.shapeProperties?.shapeBackgroundFill ?? {}, rgb = solidFill?.color?.rgbColor;
  if (propertyState !== 'RENDERED' || !rgb || (solidFill.alpha ?? 1) < 0.99) return null;
  return '#' + [rgb.red, rgb.green, rgb.blue].map((v = 0) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
const saidIn = shape => (shape?.text?.textElements ?? []).map(t => t.textRun?.content ?? '').join('').trim();
// Google's own placeholders, such as an empty title, are not anybody's work.
const isBlank = e => Boolean(e.shape?.placeholder) && !saidIn(e.shape) && !e.title && !e.description;

// Refuses anything that WWDB would not have written. The size may be different, because Google changes that itself.
function fromElement({ shape, transform: t, title, description }) {
  if (!shape || shape.placeholder || saidIn(shape) || title || description) throw new Error('This deck holds something WWDB did not make');
  // Once a shape is turned, flipped or skewed, its position is no longer its upper-left corner.
  if (!EMU[t?.unit] || t.shearX || t.shearY || !(t.scaleX > 0) || !(t.scaleY > 0)) throw new Error('A shape was turned or flipped');
  return { type: shape.shapeType, fill: hexOf(shape), x: (t.translateX ?? 0) / EMU[t.unit], y: (t.translateY ?? 0) / EMU[t.unit] };
}

// What a person added to a deck, in a few words, or null. A shape is ours by its id, or by its looks if Google changed the id.
function added({ slides = [], comments = [] }) {
  const inside = e => {
    if (e.elementGroup) return (e.elementGroup.children ?? []).map(inside).find(Boolean) ?? null;
    const said = saidIn(e.shape) || e.title || e.description;
    if (said) return `"${said.slice(0, 60)}"`;
    if (isBlank(e) || (e.shape && (/^wwdb_\d+_\d+$/.test(e.objectId) || isOurs({ type: e.shape.shapeType, fill: hexOf(e.shape) })))) return null;
    return e.shape ? 'a shape' : 'something that is not a shape';
  };
  for (const [i, s] of slides.entries()) {
    const notes = (s.slideProperties?.notesPage?.pageElements ?? []).map(e => saidIn(e.shape)).find(Boolean);
    const what = (s.pageElements ?? []).map(inside).find(Boolean) ?? (notes ? `the speaker notes "${notes.slice(0, 60)}"` : s.pageProperties?.pageBackgroundFill?.stretchedPictureFill ? 'a background picture' : null);
    if (what) return `${what} on slide ${i + 1}`;
  }
  return comments.length ? 'a comment' : null;
}
