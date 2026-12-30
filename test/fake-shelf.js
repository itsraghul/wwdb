// The smallest platform that PieceConnector can sit on: named boxes holding bytes, in memory.
// Every operation goes through call(), so tests can break any one of them.
import { PieceConnector } from '../src/connector.js';

const BASE = 'https://shelf.test/';
export function fakeShelf() {
  const shelf = { boxes: [], log: [], failures: [], onRequest: null, next: 0 };
  const send = (status, data) => new Response(status === 204 ? null : JSON.stringify(data ?? {}), { status });
  function route(method, path, body) {
    const [, id, part] = path.split('/').map(p => p || undefined).concat(undefined, undefined).toSpliced(0, 0, null);
    if (!id) {
      if (method === 'GET') return send(200, shelf.boxes.map(({ id, name }) => ({ id, name })));
      const box = { id: 'b' + ++shelf.next, name: body.name, bytes: [] };
      shelf.boxes.push(box);
      return send(200, { id: box.id });
    }
    const box = shelf.boxes.find(b => b.id === id);
    if (!box) return send(404, { message: 'No such box' });
    if (method === 'GET') return send(200, box.bytes);
    if (method === 'DELETE') { shelf.boxes = shelf.boxes.filter(b => b !== box); return send(204); }
    if (part === 'pieces') box.bytes.push(body.byte); else box.name = body.name;
    return send(200);
  }
  shelf.fail = (...steps) => { shelf.failures = steps; };
  shelf.fetch = async (url, { method = 'GET', body, headers }) => {
    const path = url.slice(BASE.length), entry = `${method} ${path}`;
    shelf.log.push(entry);
    if (headers.Authorization !== 'token') return send(401);
    const hook = shelf.onRequest;
    if (hook) await hook(entry, body && JSON.parse(body));
    const trouble = shelf.failures.shift();
    if (trouble === 'drop') throw new TypeError('network');
    if (typeof trouble === 'number') return send(trouble, { message: 'busy' });
    const response = route(method, path, body && JSON.parse(body));
    if (trouble === 'drop after') throw new TypeError('network');
    return response;
  };
  return shelf;
}

export class ShelfBackend extends PieceConnector {
  platform = 'shelf'; title = 'Shelf'; url = BASE;
  get limits() { return { recordBytes: 200, dailyBytes: 4096, totalBytes: 1000 }; }
  authorise(token) { return { Authorization: token }; }
  containers() { return this.call(BASE); }
  async create(name) { return { ...await this.call(BASE, { method: 'POST', body: JSON.stringify({ name }) }), name }; }
  async fill(c, bytes, done) {
    for (const [i, byte] of [...bytes].entries()) { await this.call(`${BASE}${c.id}/pieces`, { method: 'POST', body: JSON.stringify({ byte }) }); done(i + 1, bytes.length); }
  }
  async read(c) { return Uint8Array.from(await this.call(BASE + c.id)); }
  rename(c, name) { return this.call(BASE + c.id, { method: 'PUT', body: JSON.stringify({ name }) }); }
  remove(c) { return this.call(BASE + c.id, { method: 'DELETE', as: 'nothing', missingIsFine: true }); }
}
