// Keeps everything in memory, so it is gone when the program ends. The simplest store there is: start here to write one.
export function memoryStore() {
  const boxes = new Map();
  return {
    list: () => [...boxes].map(([id, box]) => ({ id, name: JSON.parse(box).name })),
    read: id => (boxes.has(id) ? JSON.parse(boxes.get(id)) : undefined),
    write: (id, box) => { boxes.set(id, JSON.stringify(box)); },
    remove: id => { boxes.delete(id); },
  };
}
