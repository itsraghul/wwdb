// Keeps a database in a folder, one JSON file for each box. For Node only.
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE = /^([0-9a-f]+)\.json$/;
export function folderStore(path) {
  const file = id => join(path, `${id}.json`);
  // undefined if there is no such file. Anything else that goes wrong is an error, never "not there".
  const read = async id => {
    let text;
    try { text = await readFile(file(id), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
    let box;
    try { box = JSON.parse(text); } catch {} // left undefined, and refused below
    if (typeof box?.name !== 'string') throw new Error(`${file(id)} is damaged.`);
    return box;
  };
  return {
    async list() {
      let names;
      try { names = await readdir(path); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
      const ids = names.flatMap(n => FILE.exec(n)?.[1] ?? []), boxes = await Promise.all(ids.map(read));
      return ids.flatMap((id, i) => (boxes[i] ? [{ id, name: boxes[i].name }] : []));
    },
    read,
    // Written next to the real file and then moved over it, so a crash never leaves half a box.
    async write(id, box) {
      await mkdir(path, { recursive: true });
      await writeFile(`${file(id)}.part`, JSON.stringify(box, null, 1));
      await rename(`${file(id)}.part`, file(id));
    },
    remove: id => rm(file(id), { force: true }),
  };
}
