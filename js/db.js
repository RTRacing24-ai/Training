// Tiny IndexedDB wrapper. Stores: exercises, programs, sessions (keyed by id) and meta (key/value).
const DB = (() => {
  const NAME = 'trainlog', VER = 3;
  let dbp;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(NAME, VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        ['exercises', 'programs', 'sessions', 'bodyweight', 'health'].forEach(s => { if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' }); });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  const wrap = rq => new Promise((res, rej) => { rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
  async function tx(store, mode, fn) {
    const d = await open();
    const t = d.transaction(store, mode);
    const out = fn(t);
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
    return out && out.result !== undefined ? out.result : out;
  }
  return {
    all: async store => { const d = await open(); return wrap(d.transaction(store).objectStore(store).getAll()); },
    put: (store, val) => tx(store, 'readwrite', t => t.objectStore(store).put(val)),
    putMany: (store, vals) => tx(store, 'readwrite', t => { const s = t.objectStore(store); vals.forEach(v => s.put(v)); }),
    del: (store, id) => tx(store, 'readwrite', t => t.objectStore(store).delete(id)),
    clear: store => tx(store, 'readwrite', t => t.objectStore(store).clear()),
    getMeta: async k => { const d = await open(); return wrap(d.transaction('meta').objectStore('meta').get(k)); },
    setMeta: (k, v) => tx('meta', 'readwrite', t => t.objectStore('meta').put(v, k)),
    delMeta: k => tx('meta', 'readwrite', t => t.objectStore('meta').delete(k)),
  };
})();
