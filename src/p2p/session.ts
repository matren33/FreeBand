import { applyDelta, diffWorkspace } from '../model/delta';
import { sha256Hex, workspaceHash } from '../model/hash';
import type { Annotation, Sha256, Workspace } from '../model/schema';
import { cleanText, LIMITS, parseAnnotation, parseAnnotations, parseJson, parseProject } from '../model/validate';
import type { AssetStore } from '../storage/assets';
import { SEGMENT_BYTES, type PartialStore } from './partials';
import { CHUNK_BYTES, decodeChunk, encodeChunk, parseMessage, PROTOCOL_VERSION, type BlobRef, type Message } from './protocol';

/** Canal fiable et ordonné. WebRTC en production, paire en mémoire dans les tests. */
export interface Wire {
  send(data: string | ArrayBuffer): void;
  /** Se résout quand le tampon d'envoi est redescendu. */
  drain(): Promise<void>;
  close(): void;
  onmessage: ((data: string | ArrayBuffer) => void) | null;
  onclose: (() => void) | null;
}

export interface IncomingDraft {
  from: string;
  label: string;
  hash: string;
  workspace: Workspace;
  /** Dernier état commun. `null` : fusion sans base. */
  base: Workspace | null;
  missing: Sha256[];
}

export interface SessionHost {
  name: string;
  assets: AssetStore;
  partials: PartialStore;
  workspace(): Workspace;
  snapshotHashes(): Promise<string[]>;
  snapshot(hash: string): Promise<Workspace | null>;
  saveSnapshot(ws: Workspace): Promise<string>;
  onReady(peer: { name: string; sameProject: boolean }): void;
  onDraft(draft: IncomingDraft): void;
  onAnnotation(a: Annotation, from: string): void;
  onProgress(p: { label: string; received: number; total: number } | null): void;
  onAck(hash: string): void;
  onError(message: string): void;
  onClose(): void;
}

interface Download {
  id: number; ref: BlobRef; label: string;
  /** Segments complets déjà sur disque, puis segment en cours. */
  done: Uint8Array[]; current: Uint8Array; fill: number;
  retries: number; timer: ReturnType<typeof setTimeout> | undefined;
  /** Écritures disque en file, pour garder l'ordre. */
  io: Promise<void>;
  resolve: (b: Uint8Array) => void; reject: (e: Error) => void;
}

const STALL_MS = 20_000;

export class PeerSession {
  peerName = '';
  ready = false;
  private closed = false;
  private remoteSnapshots = new Set<string>();
  private nextId = 1;
  private readonly downloads = new Map<number, Download>();
  /** Seuls ces contenus peuvent être demandés par le pair. */
  private readonly offered = new Map<Sha256, () => Promise<Uint8Array | null>>();
  private outbox: Promise<void> = Promise.resolve();
  private inbox: Promise<void> = Promise.resolve();

  constructor(private readonly wire: Wire, private readonly host: SessionHost, private readonly stallMs = STALL_MS) {
    wire.onmessage = (data) => {
      if (typeof data === 'string') {
        const m = parseMessage(data);
        if (m) void this.receive(m).catch((e: unknown) => this.fail(e));
      } else this.chunk(data);
    };
    wire.onclose = () => this.dispose();
  }

  async start(): Promise<void> {
    const ws = this.host.workspace();
    this.post({ type: 'hello', v: PROTOCOL_VERSION, name: this.host.name, projectId: ws.project.id, snapshots: (await this.host.snapshotHashes()).slice(0, 64) });
  }

  close(): void {
    if (this.closed) return;
    this.post({ type: 'bye' });
    this.wire.close();
    this.dispose();
  }

  /** Envoie l'état local : un delta si une base commune existe, l'état complet sinon. */
  async sendDraft(label: string): Promise<{ hash: string; delta: boolean; bytes: number }> {
    if (!this.ready) throw new Error('Le pair n\'est pas encore prêt.');
    const ws = this.host.workspace();
    const mine = await this.host.snapshotHashes();
    const baseHash = mine.find((h) => this.remoteSnapshots.has(h)) ?? null;
    const base = baseHash ? await this.host.snapshot(baseHash) : null;
    const hash = await this.host.saveSnapshot(ws);
    const bytes = await this.announce(ws, hash, base ? baseHash : null, base, label);
    return { hash, delta: base !== null, bytes };
  }

  sendAnnotation(annotation: Annotation): void { this.post({ type: 'annotation', annotation }); }

  /** Après une fusion : l'état reçu devient une base commune, des deux côtés. */
  async acknowledge(draft: IncomingDraft): Promise<void> {
    await this.host.saveSnapshot(draft.workspace);
    this.remoteSnapshots.add(draft.hash);
    this.post({ type: 'ack', hash: draft.hash });
  }

  private async announce(ws: Workspace, hash: string, baseHash: string | null, base: Workspace | null, label: string): Promise<number> {
    const body = new TextEncoder().encode(JSON.stringify(base ? { ops: diffWorkspace(base, ws) } : { workspace: ws }));
    const sha256 = await sha256Hex(body);
    this.offered.set(sha256, async () => body);
    for (const sha of Object.keys(ws.project.assets)) this.offered.set(sha, () => this.host.assets.get(sha));
    this.post({ type: 'draft', blob: { sha256, size: body.length }, hash, base: baseHash, label });
    return body.length;
  }

  private async receive(m: Message): Promise<void> {
    if (m.type === 'hello') {
      if (m.v !== PROTOCOL_VERSION) { this.host.onError(`Version de protocole différente (${m.v}). Rechargez les deux pages.`); this.close(); return; }
      this.peerName = cleanText(m.name, 60) || 'Pair';
      this.remoteSnapshots = new Set(m.snapshots);
      this.ready = true;
      this.host.onReady({ name: this.peerName, sameProject: m.projectId === this.host.workspace().project.id });
      return;
    }
    // Rien n'est accepté avant la poignée de main.
    if (!this.ready) return;
    switch (m.type) {
      case 'draft': this.inbox = this.inbox.then(() => this.receiveDraft(m)).catch((e: unknown) => this.fail(e)); return;
      case 'need-full': { const ws = await this.host.snapshot(m.hash); if (ws) await this.announce(ws, m.hash, null, null, ''); return; }
      case 'want': this.outbox = this.outbox.then(() => this.serve(m.id, m.sha256, m.offset)).catch((e: unknown) => this.fail(e)); return;
      case 'sent': { const d = this.downloads.get(m.id); if (d) await this.finish(d); return; }
      case 'refuse': { const d = this.downloads.get(m.id); if (d) this.settle(d, new Error('Le pair n\'a pas ce contenu.')); return; }
      case 'ack': this.remoteSnapshots.add(m.hash); this.host.onAck(m.hash); return;
      case 'annotation': this.host.onAnnotation(parseAnnotation(m.annotation), this.peerName); return;
      case 'bye': this.wire.close(); this.dispose(); return;
    }
  }

  private async receiveDraft(m: Extract<Message, { type: 'draft' }>): Promise<void> {
    if (m.blob.size > LIMITS.jsonBytes) throw new Error('Brouillon refusé : trop volumineux.');
    const base = m.base ? await this.host.snapshot(m.base) : null;
    if (m.base && !base) { this.post({ type: 'need-full', hash: m.hash }); return; }
    const body = parseJson(new TextDecoder().decode(await this.fetch(m.blob, 'Brouillon'))) as Record<string, unknown>;
    let workspace: Workspace;
    if (base) workspace = applyDelta(base, body.ops);
    else {
      const w = body.workspace as Record<string, unknown> | undefined;
      workspace = { project: parseProject(w?.project), annotations: parseAnnotations(w?.annotations) };
    }
    // L'état reconstruit doit être identique à l'octet près à celui du pair.
    if ((await workspaceHash(workspace)) !== m.hash) {
      if (base) { this.post({ type: 'need-full', hash: m.hash }); return; }
      throw new Error('Brouillon refusé : son empreinte ne correspond pas à son contenu.');
    }
    const missing: Sha256[] = [];
    for (const [sha, meta] of Object.entries(workspace.project.assets)) {
      if (await this.host.assets.has(sha)) continue;
      try { await this.host.assets.putVerified(sha, await this.fetch({ sha256: sha, size: meta.size }, meta.name)); }
      catch (e) { if (this.closed) throw e; missing.push(sha); }
    }
    this.host.onProgress(null);
    this.host.onDraft({ from: this.peerName, label: cleanText(m.label, 120), hash: m.hash, workspace, base, missing });
  }

  /* --------------------------------------------------------------- envoi */

  private async serve(id: number, sha: Sha256, offset: number): Promise<void> {
    const bytes = await this.offered.get(sha)?.();
    if (!bytes || offset > bytes.length) { this.post({ type: 'refuse', id }); return; }
    for (let at = offset; at < bytes.length && !this.closed; at += CHUNK_BYTES) {
      await this.wire.drain();
      this.wire.send(encodeChunk(id, at / CHUNK_BYTES, bytes.subarray(at, at + CHUNK_BYTES)));
    }
    this.post({ type: 'sent', id });
  }

  /* ----------------------------------------------------------- réception */

  private async fetch(ref: BlobRef, label: string): Promise<Uint8Array> {
    if (ref.size > LIMITS.assetBytes) throw new Error(`${label} : taille refusée`);
    const done = await this.host.partials.load(ref.sha256);
    // Une reprise n'a de sens que sur des segments complets.
    if (done.some((s) => s?.length !== SEGMENT_BYTES) || done.length * SEGMENT_BYTES > ref.size) { await this.host.partials.clear(ref.sha256); done.length = 0; }
    if (this.closed) throw new Error('Connexion fermée');
    return new Promise((resolve, reject) => {
      const d: Download = { id: 0, ref, label, done, current: new Uint8Array(SEGMENT_BYTES), fill: 0, retries: 0, timer: undefined, io: Promise.resolve(), resolve, reject };
      this.request(d);
    });
  }

  private request(d: Download): void {
    this.downloads.delete(d.id);
    d.id = this.nextId++;
    d.fill = 0;
    this.downloads.set(d.id, d);
    this.post({ type: 'want', id: d.id, sha256: d.ref.sha256, offset: d.done.length * SEGMENT_BYTES });
    this.watch(d);
  }

  private watch(d: Download): void {
    clearTimeout(d.timer);
    d.timer = setTimeout(() => { if (d.retries++ < 3) this.request(d); else this.settle(d, new Error(`${d.label} : le transfert ne répond plus`)); }, this.stallMs);
  }

  private chunk(frame: ArrayBuffer): void {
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
      d.io = d.io.then(() => this.host.partials.append(d.ref.sha256, index, segment)).catch(() => undefined);
      d.current = new Uint8Array(SEGMENT_BYTES);
      d.fill = 0;
    }
    this.watch(d);
    if (c.index % 16 === 0) this.host.onProgress({ label: d.label, received: received + c.data.length, total: d.ref.size });
  }

  private async finish(d: Download): Promise<void> {
    clearTimeout(d.timer);
    this.downloads.delete(d.id);
    await d.io;
    const size = d.done.length * SEGMENT_BYTES + d.fill;
    const bytes = new Uint8Array(size);
    d.done.forEach((s, i) => bytes.set(s, i * SEGMENT_BYTES));
    bytes.set(d.current.subarray(0, d.fill), d.done.length * SEGMENT_BYTES);
    await this.host.partials.clear(d.ref.sha256);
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

  private post(m: Message): void { if (!this.closed) this.wire.send(JSON.stringify(m)); }
  private fail(e: unknown): void {
    this.host.onProgress(null);
    if (!this.closed) this.host.onError(e instanceof Error ? e.message : String(e));
  }
  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    for (const d of [...this.downloads.values()]) this.settle(d, new Error('Connexion fermée'));
    this.host.onProgress(null);
    this.host.onClose();
  }
}
