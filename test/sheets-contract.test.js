// Holds Google Sheets, written before the shared protocol, to the same promises.
import { contract } from './contract.js';
import { virtualClock } from '../sim/kit.js';
import { sheetsSim } from '../sim/sheets.js';
import { SheetsBackend } from '../apps/sheets/src/sheets-backend.js';

contract('Google Sheets', {
  sim: () => sheetsSim({ clock: virtualClock() }), big: 3900,
  make: (s, o) => new SheetsBackend({ getToken: () => s.token, ...o }),
  ownStuff: s => structuredClone(s.state.files.filter(f => !f.byApp)),
});
