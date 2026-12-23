import { sha256Hex } from '../model/hash';
import type { Sha256 } from '../model/schema';
import { LIMITS } from '../model/validate';
import { SEGMENT_BYTES, type PartialStore } from './partials';
import { CHUNK_BYTES, decodeChunk, encodeChunk, type BlobRef } from './protocol';
import type { Wire } from './session';

export type TransferMessage =
  | { type: 'want'; id: number; sha256: Sha256; offset: number }
  | { type: 'sent'; id: number }
  | { type: 'refuse'; id: number };

export interface Progress { label: string; received: number; total: number }

interface Download {
  id: number; ref: BlobRef; label: string;
  /** Segments complets déjà sur disque, puis segment en cours. */
  done: Uint8Array[]; current: Uint8Array; fill: number;
  retries: number; timer: ReturnType<typeof setTimeout> | undefined;
  /** Écritures disque en file, pour garder l'ordre. */
  io: Promise<void>;
  resolve: (b: Uint8Array) => void; reject: (e: Error) => void;
}

/** Transfert de contenus désignés par leur SHA-256 : morceaux, reprise après coupure, contrôle final. */
export class Transfers {
  private closed = false;
  private nextId = 1;
  private readonly downloads = new Map<number, Download>();
  private outbox: Promise<void> = Promise.resolve();

  constructor(private readonly wire: Wire, private readonly o: {
    post(m: TransferMessage): void;
    /** `null` : contenu absent, ou que ce pair n'a pas le droit de demander. */
    offer(sha: Sha256): Promise<Uint8Array | null>;
    partials: PartialStore;
    onProgress(p: Progress | null): void;
    onError(e: unknown): void;
    stallMs: number;
  }) {}

  receive(m: TransferMessage): void {
    if (m.type === 'want') { this.outbox = this.outbox.then(() => this.serve(m.id, m.sha256, m.offset)).catch((e: unknown) => this.o.onError(e)); return; }
    const d = this.downloads.get(m.id);
    if (!d) return;
    if (m.type === 'sent') void this.finish(d).catch((e: unknown) => this.settle(d, e instanceof Error ? e : new Error(String(e))));
    else this.settle(d, new Error('Le pair n\'a pas ce contenu.'));
  }

  async fetch(ref: BlobRef, label: string): Promise<Uint8Array> {
    if (ref.size > LIMITS.assetBytes) throw new Error(`${label} : taille refusée`);
    const done = await this.o.partials.load(ref.sha256);
    // Une reprise n'a de sens que sur des segments complets.
    if (done.some((s) => s?.length !== SEGMENT_BYTES) || done.length * SEGMENT_BYTES > ref.size) { await this.o.partials.clear(ref.sha256); done.length = 0; }
    if (this.closed) throw new Error('Connexion fermée');
    return new Promise((resolve, reject) => {
      this.request({ id: 0, ref, label, done, current: new Uint8Array(SEGMENT_BYTES), fill: 0, retries: 0, timer: undefined, io: Promise.resolve(), resolve, reject });
    });
  }

  close(): void {
    this.closed = true;
    for (const d of [...this.downloads.values()]) this.settle(d, new Error('Connexion fermée'));
  }

  private async serve(id: number, sha: Sha256, offset: number): Promise<void> {
    const bytes = await this.o.offer(sha);
    if (!bytes || offset > bytes.length) { this.o.post({ type: 'refuse', id }); return; }
    for (let at = offset; at < bytes.length && !this.closed; at += CHUNK_BYTES) {
      await this.wire.drain();
      this.wire.send(encodeChunk(id, at / CHUNK_BYTES, bytes.subarray(at, at + CHUNK_BYTES)));
    }
    this.o.post({ type: 'sent', id });
  }

  private request(d: Download): void {
    this.downloads.delete(d.id);
    d.id = this.nextId++;
    d.fill = 0;
    this.downloads.set(d.id, d);
    this.o.post({ type: 'want', id: d.id, sha256: d.ref.sha256, offset: d.done.length * SEGMENT_BYTES });
    this.watch(d);
  }

  private watch(d: Download): void {
    clearTimeout(d.timer);
    d.timer = setTimeout(() => { if (d.retries++ < 3) this.request(d); else this.settle(d, new Error(`${d.label} : le transfert ne répond plus`)); }, this.o.stallMs);
  }

  chunk(frame: ArrayBuffer): void {
    const c = decodeChunk(frame);
    const d = c && this.downloads.get(c.id);
    if (!c || !d) return;
    const received = d.done.length * SEGMENT_BYTES + d.fill;
    if (c.index * CHUNK_BYTES !== received || received + c.data.length > d.ref.size) {
      if (d.retries++ < 3) this.request(d);
      else this.settle(d, new Error(`${d.label} : transfert incohérent`));
      return;
    }
    d.current.set(c.data, d.fill);
    d.fill += c.data.length;
    if (d.fill === SEGMENT_BYTES) {
      const segment = d.current, index = d.done.length;
      d.done.push(segment);
      d.io = d.io.then(() => this.o.partials.append(d.ref.sha256, index, segment)).catch(() => undefined);
      d.current = new Uint8Array(SEGMENT_BYTES);
      d.fill = 0;
    }
    this.watch(d);
    if (c.index % 16 === 0) this.o.onProgress({ label: d.label, received: received + c.data.length, total: d.ref.size });
  }

  private async finish(d: Download): Promise<void> {
    clearTimeout(d.timer);
    this.downloads.delete(d.id);
    await d.io;
    const size = d.done.length * SEGMENT_BYTES + d.fill;
    const bytes = new Uint8Array(size);
    d.done.forEach((s, i) => bytes.set(s, i * SEGMENT_BYTES));
    bytes.set(d.current.subarray(0, d.fill), d.done.length * SEGMENT_BYTES);
    await this.o.partials.clear(d.ref.sha256);
    if (size === d.ref.size && (await sha256Hex(bytes)) === d.ref.sha256) { this.settle(d, bytes); return; }
    // Contenu corrompu : on repart de zéro, une seule fois.
    if (d.retries < 3 && !this.closed) { d.retries = 3; d.done = []; this.request(d); }
    else this.settle(d, new Error(`${d.label} : contrôle d'intégrité échoué`));
  }

  private settle(d: Download, result: Uint8Array | Error): void {
    clearTimeout(d.timer);
    this.downloads.delete(d.id);
    if (result instanceof Error) d.reject(result); else d.resolve(result);
  }
}
