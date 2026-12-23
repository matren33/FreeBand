import type { Sha256 } from '../model/schema';
import { db } from '../storage/db';
import { CHUNK_BYTES } from './protocol';

/** Réception partielle, gardée sur disque : la reprise fonctionne après une coupure ou un rechargement. */
export interface PartialStore {
  /** Octets déjà reçus, sans trou depuis le début. */
  load(sha: Sha256): Promise<Uint8Array[]>;
  append(sha: Sha256, index: number, segment: Uint8Array): Promise<void>;
  clear(sha: Sha256): Promise<void>;
}

/** Un segment sur disque = 64 morceaux = 1 Mio. */
export const SEGMENT_BYTES = CHUNK_BYTES * 64;

const range = (sha: Sha256) => IDBKeyRange.bound([sha, 0], [sha, Number.MAX_SAFE_INTEGER]);

export const idbPartials: PartialStore = {
  load: (sha) => db.all<Uint8Array>('partials', range(sha)),
  append: async (sha, index, segment) => { await db.put('partials', [sha, index], segment); },
  clear: async (sha) => { await db.delete('partials', range(sha)); },
};

export class MemoryPartials implements PartialStore {
  readonly map = new Map<Sha256, Uint8Array[]>();
  async load(sha: Sha256): Promise<Uint8Array[]> { return [...(this.map.get(sha) ?? [])]; }
  async append(sha: Sha256, index: number, segment: Uint8Array): Promise<void> {
    const list = this.map.get(sha) ?? [];
    list[index] = segment;
    this.map.set(sha, list);
  }
  async clear(sha: Sha256): Promise<void> { this.map.delete(sha); }
}
