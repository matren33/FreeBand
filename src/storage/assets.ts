import { sha256Hex } from '../model/hash';
import type { Sha256 } from '../model/schema';
import { db } from './db';

/** Magasin de médias adressé par contenu. La clé est l'empreinte : le dédoublonnage est gratuit. */
export interface AssetStore {
  has(sha: Sha256): Promise<boolean>;
  get(sha: Sha256): Promise<Uint8Array | null>;
  /** Calcule l'empreinte et enregistre. */
  put(bytes: Uint8Array): Promise<Sha256>;
  /** Enregistre un média reçu. Refuse si l'empreinte ne correspond pas. */
  putVerified(sha: Sha256, bytes: Uint8Array): Promise<void>;
  delete(sha: Sha256): Promise<void>;
}

export class IntegrityError extends Error {
  constructor(expected: string, actual: string) {
    super(`Contrôle d'intégrité échoué : attendu ${expected.slice(0, 12)}, reçu ${actual.slice(0, 12)}`);
    this.name = 'IntegrityError';
  }
}

abstract class BaseStore implements AssetStore {
  abstract has(sha: Sha256): Promise<boolean>;
  abstract get(sha: Sha256): Promise<Uint8Array | null>;
  abstract delete(sha: Sha256): Promise<void>;
  protected abstract write(sha: Sha256, bytes: Uint8Array): Promise<void>;

  async put(bytes: Uint8Array): Promise<Sha256> {
    const sha = await sha256Hex(bytes);
    if (!(await this.has(sha))) await this.write(sha, bytes);
    return sha;
  }
  async putVerified(sha: Sha256, bytes: Uint8Array): Promise<void> {
    const actual = await sha256Hex(bytes);
    if (actual !== sha) throw new IntegrityError(sha, actual);
    if (!(await this.has(sha))) await this.write(sha, bytes);
  }
}

class OpfsStore extends BaseStore {
  constructor(private readonly dir: FileSystemDirectoryHandle) { super(); }
  async has(sha: Sha256): Promise<boolean> {
    try { await this.dir.getFileHandle(sha); return true; } catch { return false; }
  }
  async get(sha: Sha256): Promise<Uint8Array | null> {
    try { return new Uint8Array(await (await (await this.dir.getFileHandle(sha)).getFile()).arrayBuffer()); } catch { return null; }
  }
  async delete(sha: Sha256): Promise<void> { await this.dir.removeEntry(sha).catch(() => undefined); }
  protected async write(sha: Sha256, bytes: Uint8Array): Promise<void> {
    const handle = await this.dir.getFileHandle(sha, { create: true });
    try {
      // Le fichier n'est remplacé qu'à `close()` : une coupure ne laisse pas un média tronqué.
      const w = await handle.createWritable();
      await w.write(bytes as BufferSource);
      await w.close();
    } catch (e) {
      await this.delete(sha);
      throw e;
    }
  }
}

class IdbStore extends BaseStore {
  async has(sha: Sha256): Promise<boolean> { return (await db.keys('assets', IDBKeyRange.only(sha))).length > 0; }
  async get(sha: Sha256): Promise<Uint8Array | null> { return (await db.get<Uint8Array>('assets', sha)) ?? null; }
  async delete(sha: Sha256): Promise<void> { await db.delete('assets', sha); }
  protected async write(sha: Sha256, bytes: Uint8Array): Promise<void> { await db.put('assets', sha, bytes); }
}

export class MemoryStore extends BaseStore {
  private readonly map = new Map<Sha256, Uint8Array>();
  async has(sha: Sha256): Promise<boolean> { return this.map.has(sha); }
  async get(sha: Sha256): Promise<Uint8Array | null> { return this.map.get(sha) ?? null; }
  async delete(sha: Sha256): Promise<void> { this.map.delete(sha); }
  protected async write(sha: Sha256, bytes: Uint8Array): Promise<void> { this.map.set(sha, bytes); }
}

/** OPFS si le navigateur sait y écrire depuis la page, sinon IndexedDB. */
export async function openAssetStore(): Promise<{ store: AssetStore; kind: 'opfs' | 'indexeddb' }> {
  try {
    if ('createWritable' in FileSystemFileHandle.prototype) {
      const root = await navigator.storage.getDirectory();
      return { store: new OpfsStore(await root.getDirectoryHandle('assets', { create: true })), kind: 'opfs' };
    }
  } catch { /* navigation privée ou stockage interdit */ }
  return { store: new IdbStore(), kind: 'indexeddb' };
}
