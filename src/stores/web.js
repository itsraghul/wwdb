// Keeps a database in the browser's localStorage. `prefix` tells several databases apart.
export function webStore(prefix = 'wwdb', storage = globalThis.localStorage) {
  const start = `${prefix}:`;
  const keys = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(k => k.startsWith(start));
  const read = id => JSON.parse(storage.getItem(start + id)) ?? undefined;
  return {
    list: () => keys().map(k => ({ id: k.slice(start.length), name: read(k.slice(start.length)).name })),
    read,
    write: (id, box) => { storage.setItem(start + id, JSON.stringify(box)); },
    remove: id => { storage.removeItem(start + id); },
  };
}
