// A stand-in for the Drive and Sheets calls WWDB makes. It is not Google.
export function fakeGoogle() {
  const files = new Map(), log = [];
  let n = 0, failures = [];
  const reply = (status, data, headers = {}) => new Response(JSON.stringify(data), { status, headers });
  const bad = message => reply(400, { error: { message } });
  const f32 = v => Math.fround(v);
  async function fetch(url, { method = 'GET', body } = {}) {
    const u = new URL(url), data = body && JSON.parse(body);
    log.push(method + ' ' + u.pathname);
    if (failures.length) { const f = failures.shift(); if (f === 'drop') throw new TypeError('network'); return reply(f, { error: { message: 'busy' } }, { 'Retry-After': '1' }); }
    if (u.pathname === '/drive/v3/files' && method === 'GET') return reply(200, { files: [...files].filter(([, f]) => !f.trashed).map(([id]) => ({ id })) });
    if (u.pathname === '/drive/v3/files') { const id = 'file' + ++n; files.set(id, { ...data, sheets: [{ id: 0, title: 'Sheet1', rows: 1000, cols: 26, cells: [] }] }); return reply(200, { id }); }
    if (u.pathname.startsWith('/drive/v3/files/')) { Object.assign(files.get(u.pathname.split('/').pop()), data); return reply(200, {}); }
    const [id, action] = u.pathname.split('/').pop().split(':'), file = files.get(id);
    if (action === 'batchUpdate') {
      const next = structuredClone(file.sheets); // applied only if every request works
      for (const r of data.requests) {
        if (r.deleteSheet) { const i = next.findIndex(s => s.id === r.deleteSheet.sheetId); if (i < 0) return bad('No such sheet'); if (next.length === 1) return bad("You can't remove all the sheets"); next.splice(i, 1); }
        if (r.addSheet) { const p = r.addSheet.properties; if (next.some(s => s.title === p.title || s.id === p.sheetId)) return bad('Sheet already exists'); next.push({ id: p.sheetId, title: p.title, rows: p.gridProperties.rowCount, cols: p.gridProperties.columnCount, cells: [] }); }
        if (r.updateCells) next.find(s => s.id === r.updateCells.start.sheetId).cells = r.updateCells.rows.map(row => row.values.map(v => {
          const c = v.userEnteredFormat.backgroundColorStyle.rgbColor, out = {};
          for (const k of ['red', 'green', 'blue']) if (c[k]) out[k] = f32(c[k]);
          return out;
        }));
      }
      file.sheets = next;
      return reply(200, {});
    }
    const ranges = u.searchParams.getAll('ranges').map(r => r.slice(1, -1));
    return reply(200, { sheets: file.sheets.filter(s => !ranges.length || ranges.includes(s.title)).map(s => ({
      properties: { ...(s.id && { sheetId: s.id }), title: s.title, gridProperties: { rowCount: s.rows, columnCount: s.cols } },
      ...(ranges.length && { data: [{ rowData: s.cells.map(r => ({ values: r.map(rgbColor => ({ userEnteredFormat: { backgroundColorStyle: { rgbColor } } })) })) }] }),
    })) });
  }
  return { fetch, files, log, fail: (...f) => { failures = f; } };
}
