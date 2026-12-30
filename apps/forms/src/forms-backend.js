// The Google Forms connector: one unpublished quiz per record, one checkbox question per byte.
// The data is which answers are marked correct. The protocol is in src/connector.js.
import { PieceConnector } from '../../../src/connector.js';
import { WwdbError } from '../../../src/errors.js';
import { encode, decode, isOurs } from '../../../src/codecs/quiz.js';

const FORMS = 'https://forms.googleapis.com/v1/forms';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
// Only forms. The Sheets connector shares this permission, so its spreadsheet would be listed too.
const OURS = "mimeType = 'application/vnd.google-apps.form' and trashed = false";
// What a responder would see if someone published the form. Never the data, and the same for every record.
const LOOKS = 6; // tries at getting the same list twice
const TITLE = 'General knowledge quiz';

// recordBytes: every byte is a question with nine options, and encryption adds 29. A full record is 157
// questions and 1,413 options. Google allows 300 pieces of content in a form, and its help forum says 2,000
// options, so this stays well inside both.
// dailyBytes: the WWDB limit for every platform. Google allows 150 writes a minute and any number a day, and a
// save needs only three writes, whatever its size.
// totalBytes: Google gives no limit on how many forms an account may hold. This keeps it to a few hundred.
export const LIMITS = { recordBytes: 128, dailyBytes: 4096, totalBytes: 16 * 1024 };

export class FormsBackend extends PieceConnector {
  // Getters, because the base class reads these before fields would exist.
  get platform() { return 'forms'; }
  get title() { return 'Google Forms'; }
  get limits() { return LIMITS; }
  get url() { return 'https://docs.google.com/forms/'; }
  link(c) { return `https://docs.google.com/forms/d/${c.id}/edit`; }
  authorise(token) { return { Authorization: `Bearer ${token}` }; }

  async containers() {
    let { found, pages } = await this.#list();
    // If another window bins a form between two pages, the rest can move up and one gets skipped, so a saved record
    // would look deleted. A list of several pages counts only once it comes back the same twice.
    for (let looks = 1; pages > 1; looks++) {
      if (looks === LOOKS) throw new WwdbError(this.platform, 'Your list of forms kept changing, so nothing was touched. Try again.');
      const again = await this.#list();
      if (again.pages === 1 || sameList(again.found, found)) { found = again.found; break; }
      ({ found, pages } = again);
    }
    if (found.some(f => /^WWDB /.test(f.name) && typeof f.ownedByMe !== 'boolean')) throw new WwdbError(this.platform, 'Google Drive did not say who owns a WWDB form, so nothing was touched.');
    return found.filter(f => f.ownedByMe).map(({ id, name }) => ({ id, name }));
  }

  async create(name) {
    // Google's pages disagree on whether a form starts closed, so say so, and check the answer in fill().
    const made = await this.#send(`${FORMS}?unpublished=true`, { info: { title: TITLE, documentTitle: name } });
    return { id: made.formId, name, made };
  }

  async fill(c, bytes, done) {
    const made = c.made, state = made.publishSettings?.publishState;
    if (!state || isOpen(state)) await this.#close(c);
    // One Google page says documentTitle is ignored here. Without its name, a leftover form could never be swept up.
    if (made.info?.documentTitle !== c.name) await this.rename(c, c.name);
    const quiz = encode(bytes);
    // Google applies all of these or none. The quiz setting comes first, because they are checked in order.
    await this.#send(`${FORMS}/${c.id}:batchUpdate`, { requests: [
      { updateSettings: { settings: { quizSettings: { isQuiz: true } }, updateMask: 'quizSettings.isQuiz' } },
      ...quiz.map((q, index) => ({ createItem: { item: toItem(q), location: { index } } })),
    ] });
    done(quiz.length, quiz.length);
  }

  async read(c) {
    const form = await this.call(`${FORMS}/${c.id}`);
    if (!form.settings?.quizSettings?.isQuiz) throw new Error('This form is no longer a quiz');
    return decode((form.items ?? []).map(fromItem));
  }
  rename(c, name) { return this.#send(`${DRIVE}/${c.id}?fields=id,name`, { name }, 'PATCH'); }

  // Moves the form to the Drive bin, where Google keeps it for 30 days, unless the user added something to it.
  async remove(c) {
    if (await this.#onlyOurs(c)) await this.call(`${DRIVE}/${c.id}?fields=id`, { ...json({ trashed: true }, 'PATCH'), missingIsFine: true });
  }
  // Looks at every form before removing the first, so that a refusal leaves the whole database in place.
  async wipe(containers) {
    for (const c of containers) await this.#onlyOurs(c);
    await super.wipe(containers);
  }
  drawn(bytes) { return { quiz: encode(bytes) }; }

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
      if (page.incompleteSearch) throw new WwdbError(this.platform, 'Google Drive could not list every form, so nothing was touched. Try again.');
      found.push(...page.files ?? []);
      if (!(pageToken = page.nextPageToken)) return { found, pages };
    }
  }
  #send(url, body, method = 'POST') { return this.call(url, json(body, method)); }
  async #close(c) {
    const publishState = { isPublished: false, isAcceptingResponses: false };
    const { publishSettings } = await this.#send(`${FORMS}/${c.id}:setPublishSettings`, { publishSettings: { publishState }, updateMask: 'publish_state' });
    if (isOpen(publishSettings?.publishState)) throw new WwdbError(this.platform, 'Google Forms left the new form open to responses.');
  }
  // True if WWDB made everything in the form, moved or edited questions included. False if the form is already gone.
  async #onlyOurs(c) {
    const form = await this.call(`${FORMS}/${c.id}`, { missingIsFine: true });
    const other = form?.items?.find(item => item.description || item.questionItem?.image || !isOurs({ title: item.title, options: optionsOf(item) }));
    if (other) throw new WwdbError(this.platform, `The form "${c.name}" also holds something WWDB did not make${other.title ? `, "${other.title}"` : ''}, so WWDB did not remove it. Copy it somewhere else, delete it from this form and try again.`);
    return Boolean(form);
  }
}

// Google doesn't say what order it lists files in, so the order doesn't count.
const sameList = (a, b) => { const key = list => JSON.stringify(list.map(f => JSON.stringify(f)).sort()); return key(a) === key(b); };
const json = (body, method) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// Google may leave out false values, so a closed form can have an empty publishState.
const isOpen = state => Boolean(state?.isPublished || state?.isAcceptingResponses);
const optionsOf = item => item.questionItem?.question?.choiceQuestion?.options?.map(o => o.value) ?? [];

const toItem = ({ title, options, points, correct }) => ({ title, questionItem: { question: {
  grading: { pointValue: points, correctAnswers: { answers: correct.map(value => ({ value })) } },
  choiceQuestion: { type: 'CHECKBOX', options: options.map(value => ({ value })) },
} } });
// Refuses anything that WWDB would not have written.
function fromItem(item) {
  const { grading, choiceQuestion: choice } = item.questionItem?.question ?? {};
  const odd = choice?.type !== 'CHECKBOX' || choice.shuffle || choice.options?.some(o => o.isOther || o.image || o.goToAction || o.goToSectionId);
  if (odd || !grading || item.description || item.questionItem.image) throw new Error('This form holds something WWDB did not make');
  return { title: item.title, options: optionsOf(item), points: grading.pointValue, correct: grading.correctAnswers?.answers?.map(a => a.value) };
}
