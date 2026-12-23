import type { Annotation, Sha256 } from '../model/schema';

/**
 * Protocole P2P, version 1. Un seul canal fiable et ordonné.
 * - Texte : messages de contrôle JSON, un par trame.
 * - Binaire : morceaux de média, en-tête de 8 octets [transfert u32][indice u32] puis données.
 *
 *   A                                  B
 *   |-- hello ------------------------>|   version, projet, instantanés connus
 *   |<------------------------ hello --|
 *   |-- draft {blob, base, hash} ----->|   annonce : tout contenu est désigné par son SHA-256
 *   |<---------- want {sha, offset} ---|   offset > 0 : reprise
 *   |== morceaux binaires ============>|
 *   |-- sent ------------------------->|   le receveur vérifie le SHA-256 complet
 *   |<---------- want (médias) --------|   seulement ceux qui manquent
 *   |<--------------- ack {hash} ------|   après fusion : `hash` devient une base commune
 */

export const PROTOCOL_VERSION = 1;
/** 16 Kio : taille acceptée par tous les navigateurs. */
export const CHUNK_BYTES = 16 * 1024;
export const HEADER_BYTES = 8;
export const HIGH_WATER = 1024 * 1024;

export interface BlobRef { sha256: Sha256; size: number }

export type Message =
  | { type: 'hello'; v: number; name: string; projectId: string; snapshots: string[] }
  | { type: 'draft'; blob: BlobRef; hash: string; base: string | null; label: string }
  | { type: 'need-full'; hash: string }
  | { type: 'want'; id: number; sha256: Sha256; offset: number }
  | { type: 'sent'; id: number }
  | { type: 'refuse'; id: number }
  | { type: 'ack'; hash: string }
  | { type: 'annotation'; annotation: Annotation }
  | { type: 'bye' };

export function encodeChunk(id: number, index: number, data: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(HEADER_BYTES + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, id);
  view.setUint32(4, index);
  out.set(data, HEADER_BYTES);
  return out.buffer;
}

export function decodeChunk(frame: ArrayBuffer): { id: number; index: number; data: Uint8Array } | null {
  if (frame.byteLength <= HEADER_BYTES || frame.byteLength > HEADER_BYTES + CHUNK_BYTES) return null;
  const view = new DataView(frame);
  return { id: view.getUint32(0), index: view.getUint32(4), data: new Uint8Array(frame, HEADER_BYTES) };
}

const HASH = /^[0-9a-f]{64}$/;
const isHash = (v: unknown): v is string => typeof v === 'string' && HASH.test(v);
const isCount = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** Contrôle de forme. Une trame inattendue donne `null` et reste sans effet. */
export function parseMessage(text: string): Message | null {
  if (text.length > 256 * 1024) return null;
  let m: Record<string, unknown>;
  try { m = JSON.parse(text) as Record<string, unknown>; } catch { return null; }
  if (typeof m !== 'object' || m === null) return null;
  switch (m.type) {
    case 'hello': {
      if (!isCount(m.v) || typeof m.name !== 'string' || typeof m.projectId !== 'string' || !Array.isArray(m.snapshots)) return null;
      return { type: 'hello', v: m.v, name: m.name, projectId: m.projectId, snapshots: m.snapshots.filter(isHash).slice(0, 64) };
    }
    case 'draft': {
      const b = m.blob as Record<string, unknown> | undefined;
      if (!b || !isHash(b.sha256) || !isCount(b.size) || !isHash(m.hash) || !(m.base === null || isHash(m.base)) || typeof m.label !== 'string') return null;
      return { type: 'draft', blob: { sha256: b.sha256, size: b.size }, hash: m.hash, base: m.base, label: m.label };
    }
    case 'need-full': return isHash(m.hash) ? { type: 'need-full', hash: m.hash } : null;
    case 'want': return isCount(m.id, 0xffffffff) && isHash(m.sha256) && isCount(m.offset) && m.offset % CHUNK_BYTES === 0 ? { type: 'want', id: m.id, sha256: m.sha256, offset: m.offset } : null;
    case 'sent': case 'refuse': return isCount(m.id, 0xffffffff) ? { type: m.type, id: m.id } : null;
    case 'ack': return isHash(m.hash) ? { type: 'ack', hash: m.hash } : null;
    case 'annotation': return typeof m.annotation === 'object' && m.annotation !== null ? { type: 'annotation', annotation: m.annotation as Annotation } : null;
    case 'bye': return { type: 'bye' };
    default: return null;
  }
}
