// Checks for things you add. Each one throws at the first promise that is broken, and resolves to how many
// things it tried. A new platform has a longer list of promises: see test/contract.js.

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ');
const short = bytes => (bytes.length > 24 ? `${hex(bytes.slice(0, 24))} …` : hex(bytes));

// Tries a format on many inputs. Every one must come back exactly as it was.
export async function checkFormat({ encode, decode, maxBytes = 300 }) {
  const random = n => crypto.getRandomValues(new Uint8Array(n)), sizes = [1, 2, 3, 4, 7, 20, 28, 29, 64, 157, 300, maxBytes].filter(n => n <= Math.min(maxBytes, 300));
  const inputs = [
    ...sizes.flatMap(n => [random(n), random(n), new Uint8Array(n), new Uint8Array(n).fill(255)]), // zeros at the front are the first thing to get lost
    ...Array.from({ length: 256 }, (_, b) => Uint8Array.of(b)),
  ];
  for (const bytes of inputs) {
    const fail = (what, cause) => { throw new Error(`This format ${what} for ${bytes.length} ${bytes.length === 1 ? 'byte' : 'bytes'}: ${short(bytes)}`, { cause }); };
    let back;
    try { back = Uint8Array.from(await decode(JSON.parse(JSON.stringify(await encode(bytes.slice()))))); }
    catch (e) { fail(`threw "${e.message}"`, e); }
    if (back.length !== bytes.length || back.some((b, i) => b !== bytes[i])) fail(`gave back ${back.length ? short(back) : 'nothing'}`);
  }
  return inputs.length;
}

const promise = (kept, what) => { if (!kept) throw new Error(`This ${what}.`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Needs an empty store, and leaves it empty. `reopen` returns a second look at the same data, such as another
// connection or window. Leave it out for a store that nothing else can open.
export async function checkStore(store, { reopen } = {}) {
  let tried = 0;
  const keeps = (kept, what) => { tried++; promise(kept, `store ${what}`); };
  const names = async s => (await s.list()).map(b => `${b.id} ${b.name}`).sort();
  const a = { name: 'WWDB writing 0123abcd s0ck5', data: null }, b = { name: 'WWDB cover 0123abcd', data: { odd: ['Zoë 😀', 0.1, '', null, false], deep: [[0], [255]] } };
  const data = structuredClone(b.data); // `b` itself may end up inside the store

  keeps(same(await store.list(), []), 'is not empty, or list() does not return a list');
  keeps((await store.read('0a') ?? null) === null, 'must return nothing for an id it does not have');
  await store.remove('0a'); // must not throw
  await store.write('0a', a); await store.write('0b', b);
  keeps(same(await names(store), [`0a ${a.name}`, `0b ${b.name}`]), 'does not list everything straight after a write');
  const got = await store.read('0b');
  keeps(got?.name === b.name && same(got.data, data), 'gives back a box that is different from the one it was given');
  got.data.odd.push('meddling');
  keeps(same((await store.read('0b')).data, data), 'lets a change to what read() returned leak back in');
  await store.write('0a', { name: 'WWDB new name', data: structuredClone(data) });
  keeps(same(await names(store), ['0a WWDB new name', `0b ${b.name}`]) && same((await store.read('0a')).data, data), 'does not replace a whole box when the id is used again');
  const big = 'x'.repeat(200_000); // a record of 4 KB can become a disguise about this long
  await store.write('0a', { name: 'big', data: [big] });
  keeps((await store.read('0a')).data[0] === big, 'cuts off a box of 200 KB');
  if (reopen) {
    const other = await reopen();
    keeps(same(await names(other), await names(store)), 'does not show its boxes when opened a second time');
    await other.remove('0a');
    keeps(same(await names(store), [`0b ${b.name}`]), 'does not notice what was removed elsewhere');
  }
  await store.remove('0a'); await store.remove('0b');
  keeps(same(await store.list(), []) && (await store.read('0b') ?? null) === null, 'still has a box after removing it');
  return tried;
}

// Leaves the cache without the entries it used. Forgetting is always allowed, so only wrong answers count.
export async function checkCache(cache) {
  let tried = 0;
  const keeps = (kept, what) => { tried++; promise(kept, `cache ${what}`); };
  const one = 'local WWDB 0123-1-check-1', two = 'local WWDB 0123-2-check-1', text = 'QUJD'.repeat(1400);
  const holds = async (name, wanted) => { const got = await cache.get(name) ?? null; return got === null || got === wanted; };
  keeps((await cache.get(one) ?? null) === null, 'must return nothing for a name it does not have');
  await cache.delete(one); // must not throw
  await cache.set(one, text);
  keeps((await cache.get(one) ?? null) !== null, 'does not keep anything');
  await cache.set(two, 'dHdv');
  keeps(await holds(one, text) && await holds(two, 'dHdv'), 'mixes up or changes its entries');
  await cache.set(two, 'bmV3');
  keeps(await holds(two, 'bmV3'), 'returns an old entry after a new one was set');
  await cache.delete(one); await cache.delete(two);
  keeps((await cache.get(one) ?? null) === null && (await cache.get(two) ?? null) === null, 'returns an entry after deleting it');
  return tried;
}
