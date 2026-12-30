// Keeps records in the browser's localStorage, still encrypted, so they survive a reload.
export function webCache(prefix = 'wwdb-cache', storage = globalThis.localStorage) {
  return {
    get: name => storage.getItem(`${prefix}:${name}`),
    set: (name, text) => { storage.setItem(`${prefix}:${name}`, text); },
    delete: name => { storage.removeItem(`${prefix}:${name}`); },
  };
}
