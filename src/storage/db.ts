/** Enveloppe minimale d'IndexedDB. */

const NAME = 'freeband';
const VERSION = 2;
export const STORES = ['projects', 'snapshots', 'links', 'assets', 'partials', 'settings', 'backups', 'rooms'] as const;
export type StoreName = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => { for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); };
    req.onsuccess = () => {
      const db = req.result;
      // Un autre onglet migre la base : on lui cède la place.
      db.onversionchange = () => { db.close(); opening = null; };
      db.onclose = () => { opening = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Une autre fenêtre FreeBand bloque la base locale. Fermez-la.'));
  }).catch((e: unknown) => { opening = null; throw e; });
  return opening;
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = body(tx.objectStore(store));
    // On attend la fin de la transaction, pas de la requête : l'écriture est alors validée.
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Transaction IndexedDB annulée'));
  });
}

export const db = {
  get: <T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> => run<T>(store, 'readonly', (s) => s.get(key) as IDBRequest<T>),
  put: (store: StoreName, key: IDBValidKey, value: unknown): Promise<unknown> => run(store, 'readwrite', (s) => s.put(value, key)),
  delete: (store: StoreName, key: IDBValidKey | IDBKeyRange): Promise<unknown> => run(store, 'readwrite', (s) => s.delete(key)),
  all: async <T>(store: StoreName, range?: IDBKeyRange): Promise<T[]> => (await run<T[]>(store, 'readonly', (s) => s.getAll(range) as IDBRequest<T[]>)) ?? [],
  keys: async (store: StoreName, range?: IDBKeyRange): Promise<IDBValidKey[]> => (await run(store, 'readonly', (s) => s.getAllKeys(range))) ?? [],
};
