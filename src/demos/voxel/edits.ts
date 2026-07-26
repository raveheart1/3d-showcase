/**
 * Edit persistence — sparse per-chunk diffs in IndexedDB, keyed by
 * `${seed}:${cx},${cy},${cz}`, value a flattened [index, blockId, ...] array.
 * Own tiny wrapper (the shared idb.ts is posters-only); best-effort like the
 * poster cache: any failure degrades to "no persistence" without breaking
 * the demo.
 */

const DB_NAME = 'voxel-edits';
const STORE = 'diffs';

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/** load every diff for one seed (prefix scan), as chunkKey -> flat diff */
export async function loadEditDiffs(seed: number): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  const db = await openDb();
  if (!db) return out;
  try {
    const prefix = `${seed}:`;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
      const req = tx.objectStore(STORE).openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor === null) {
          resolve();
          return;
        }
        const key = String(cursor.key);
        out.set(key.slice(prefix.length), cursor.value as number[]);
        cursor.continue();
      };
      req.onerror = () => resolve();
    });
  } finally {
    db.close();
  }
  return out;
}

export async function putEditDiff(chunkKey: string, seed: number, diff: number[]): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(diff, `${seed}:${chunkKey}`);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } finally {
    db.close();
  }
}
