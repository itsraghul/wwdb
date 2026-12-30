// Remembers the last few records in memory, and forgets the one used longest ago.
export function smallCache(most = 50) {
  const kept = new Map();
  return {
    get(name) {
      const text = kept.get(name);
      if (text !== undefined) { kept.delete(name); kept.set(name, text); } // now the newest
      return text;
    },
    set(name, text) {
      kept.delete(name); kept.set(name, text);
      if (kept.size > most) kept.delete(kept.keys().next().value);
    },
    delete: name => { kept.delete(name); },
  };
}
