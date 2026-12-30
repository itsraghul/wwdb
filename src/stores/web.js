// Keeps a database in the browser's localStorage. `prefix` tells several databases apart.
export function webStore(prefix = 'wwdb', storage = globalThis.localStorage) {
  const start = `${prefix}:`;
  const keys = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(k => k.startsWith(start));
  // undefined only if there is no such box. A damaged one is an error, never "not there".
  const read = id => {
    const text = storage.getItem(start + id);
    if (text === null) return undefined;
    let box;
    try { box = JSON.parse(text); } catch {}
    if (typeof box?.name !== 'string') throw new Error(`${start + id} is damaged.`);
    return box;
  };
  return {
    list: () => keys().map(k => k.slice(start.length)).flatMap(id => { const box = read(id); return box ? [{ id, name: box.name }] : []; }),
    read,
    write: (id, box) => { storage.setItem(start + id, JSON.stringify(box)); },
    remove: id => { storage.removeItem(start + id); },
  };
}
