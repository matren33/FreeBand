import { applyLive, isOps, Replica } from '../model/live';
import type { DeltaOp } from '../model/delta';
import { workspaceHash } from '../model/hash';
import type { Sha256, Workspace } from '../model/schema';
import { cleanText, ID_PATTERN, parseAnnotations, parseProject, SHA_PATTERN } from '../model/validate';
import type { AssetStore } from '../storage/assets';
import type { PartialStore } from './partials';
import { CHUNK_BYTES } from './protocol';
import { openSignal, sealSignal, type Mailbox, type RoomSecrets, type Signal } from './room';
import type { Wire } from './session';
import { Transfers, type Progress, type TransferMessage } from './transfer';
import type { Description } from './webrtc';

/**
 * Salon en direct. Connexions en étoile : chaque invité est relié à l'hôte seulement.
 *
 * - L'hôte range les modifications dans un ordre unique et les renvoie à tous (`ops`).
 * - Les sons suivent, désignés par leur SHA-256 : auteur vers hôte, puis hôte vers les autres.
 * - Si l'hôte part ou tombe, l'invité le plus ancien prend sa place avec le même code.
 * - Deux hôtes pour un même code (réseau coupé en deux) : celui qui a le moins de membres rejoint l'autre.
 */

/** 2 : la musique garde la liste de ses participants. */
export const LIVE_VERSION = 2;
export const PEOPLE = ['#ff9f43', '#4cc9f0', '#f368e0', '#7bed9f', '#ffe066', '#ff6b6b', '#c8b6ff', '#e0e0e0'] as const;

export type Doing = 'idle' | 'listen' | 'record' | 'move' | 'trim' | 'automation' | 'notes' | 'mix' | 'sound' | 'import' | 'edit' | 'compare' | 'away';
const DOINGS = new Set<string>(['idle', 'listen', 'record', 'move', 'trim', 'automation', 'notes', 'mix', 'sound', 'import', 'edit', 'compare', 'away'] satisfies Doing[]);
/** Pointeur dans l'arrangement (`y` : fraction de la hauteur de la piste) ou dans le piano roll (`y` : hauteur de note). */
export interface Place { in: 'arrange' | 'piano'; id: string; tick: number; y: number }
export interface Presence { at: Place | null; clips: string[]; doing: Doing; on: string | null }
/** `id` change à chaque salon ; `person` est la fiche de la personne dans la musique. */
export interface Member { id: string; person: string; name: string; color: number; host: boolean }
export const IDLE: Presence = { at: null, clips: [], doing: 'idle', on: null };

export type Phase = 'seeking' | 'host' | 'comparing' | 'guest' | 'lost' | 'closed';

type Message = TransferMessage
  | { type: 'join'; v: number; name: string; person: string }
  | { type: 'welcome'; v: number; state: unknown; members: Member[]; max: number; maxBytes: number }
  | { type: 'refused'; text: string }
  | { type: 'edit'; n: number; ops: DeltaOp[] }
  | { type: 'ops'; by: string; n: number; ops: DeltaOp[] }
  | { type: 'check'; hash: string } | { type: 'agree'; hash: string } | { type: 'resync' } | { type: 'state'; state: unknown }
  | { type: 'members'; members: Member[] } | { type: 'name'; name: string }
  | { type: 'me'; p: Presence } | { type: 'who'; list: [string, Presence][] }
  | { type: 'have'; shas: Sha256[] }
  | { type: 'ping' } | { type: 'bye'; next: string | null };

export interface Link {
  readonly opened: Promise<Wire>;
  offer(): Promise<Description>;
  answer(offer: Description): Promise<Description>;
  accept(answer: Description): Promise<void>;
  cancel(): void;
}

export interface LiveApp {
  assets: AssetStore;
  partials: PartialStore;
  name(): string;
  person(): string;
  workspace(): Workspace;
  /** Remplace l'état affiché par celui du salon. */
  show(ws: Workspace): void;
  /** À l'entrée ou au retour : raccorde la version locale. `null` : la personne renonce. */
  reconcile(room: () => Workspace, signal: AbortSignal): Promise<Workspace | null>;
  backup(reason: string): Promise<void>;
  /**
   * Dernier état que les deux côtés ont confirmé, à garder comme base de comparaison.
   * Jamais un état connu d'ici seulement : au retour, il ferait passer un travail isolé pour déjà partagé.
   */
  persist(server: Workspace): void;
  onChange(): void;
  onPresence(): void;
  onProgress(p: Progress | null): void;
  onAsset(sha: Sha256): void;
  onNotice(kind: 'info' | 'error', text: string): void;
}

export interface Pace { tick: number; seek: number; lost: number; takeover: number; join: number; here: number; check: number; edit: number; pointer: number }
export const PACE: Pace = { tick: 1000, seek: 3000, lost: 12_000, takeover: 7000, join: 25_000, here: 25_000, check: 5000, edit: 70, pointer: 90 };

const FRAME = 60_000;
const MAX_TEXT = 64 * 1024 * 1024;
const LINK_MS = 25_000;

export function parsePresence(v: unknown): Presence {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>, a = o.at as Record<string, unknown> | null | undefined;
  const id = (x: unknown): x is string => typeof x === 'string' && ID_PATTERN.test(x);
  const at = a && (a.in === 'arrange' || a.in === 'piano') && (id(a.id) || a.id === '') && Number.isFinite(a.tick) && Number.isFinite(a.y)
    ? { in: a.in, id: a.id as string, tick: Math.max(0, a.tick as number), y: Math.max(0, Math.min(200, a.y as number)) } as Place : null;
  return { at, clips: Array.isArray(o.clips) ? o.clips.filter(id).slice(0, 50) : [], doing: DOINGS.has(o.doing as string) ? o.doing as Doing : 'idle', on: id(o.on) ? o.on : null };
}
const personId = (v: unknown): string => (typeof v === 'string' && ID_PATTERN.test(v) ? v : '');
function parseMembers(v: unknown): Member[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 32).flatMap((x: Record<string, unknown> | null) => (x && typeof x.id === 'string' ? [{ id: x.id.slice(0, 64), person: personId(x.person), name: cleanText(x.name, 40) || 'Invité', color: Number(x.color) % PEOPLE.length || 0, host: x.host === true }] : []));
}
const parseState = (v: unknown): Workspace => { const w = v as Record<string, unknown> | null; return { project: parseProject(w?.project), annotations: parseAnnotations(w?.annotations) }; };
/** Poids des médias réellement utilisés par des clips. */
export function songBytes(ws: Workspace): number {
  const used = new Set(ws.project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'audio' ? [c.asset] : []))));
  let n = 0;
  for (const sha of used) n += ws.project.assets[sha]?.size ?? 0;
  return n;
}

/** Une connexion ouverte. Les longs messages sont coupés en trames ; l'ordre est conservé. */
class Peer {
  name = 'Invité';
  person = '';
  color = 0;
  joined = false;
  heard = Date.now();
  readonly since = Date.now();
  readonly have = new Set<Sha256>();
  readonly told = new Set<Sha256>();
  readonly transfers: Transfers;
  pumping = false;
  private closed = false;
  private incoming = '';
  private out: Promise<void> = Promise.resolve();

  constructor(readonly id: string, private readonly wire: Wire, o: {
    offer(sha: Sha256): Promise<Uint8Array | null>; partials: PartialStore; onProgress(p: Progress | null): void;
    onMessage(m: Message): void; onClose(): void; stallMs: number;
  }) {
    this.transfers = new Transfers(wire, { post: (m) => this.post(m), offer: o.offer, partials: o.partials, onProgress: o.onProgress, onError: () => undefined, stallMs: o.stallMs });
    wire.onmessage = (data) => {
      if (this.closed) return;
      this.heard = Date.now();
      if (typeof data !== 'string') { this.transfers.chunk(data); return; }
      this.incoming += data.slice(1);
      if (this.incoming.length > MAX_TEXT) { this.incoming = ''; return; }
      if (data[0] !== '.') return;
      const text = this.incoming;
      this.incoming = '';
      let m: unknown;
      try { m = JSON.parse(text); } catch { return; }
      if (typeof m === 'object' && m !== null && typeof (m as Message).type === 'string') o.onMessage(m as Message);
    };
    wire.onclose = () => { if (this.closed) return; this.closed = true; this.transfers.close(); o.onClose(); };
  }
  post(m: Message): void {
    if (this.closed) return;
    const text = JSON.stringify(m);
    this.out = this.out.then(async () => {
      for (let i = 0; i < text.length && !this.closed; i += FRAME) {
        if (text.length > FRAME) await this.wire.drain();
        this.wire.send((i + FRAME < text.length ? '+' : '.') + text.slice(i, i + FRAME));
      }
    }).catch(() => undefined);
  }
  /** Ferme sans prévenir l'application. */
  async close(): Promise<void> { if (this.closed) return; await this.out; this.closed = true; this.transfers.close(); this.wire.close(); }
}

export class LiveRoom {
  readonly me = crypto.randomUUID();
  phase: Phase = 'seeking';
  members: Member[] = [];
  readonly presence = new Map<string, Presence>();
  maxBytes: number;
  maxMembers: number;

  private replica: Replica;
  private readonly peers = new Map<string, Peer>();
  /** Connexions en cours. Offre et réponse sont gardées pour être renvoyées si un message se perd. */
  private readonly links = new Map<string, { link: Link; at: number; offer?: string; answer?: string; answered?: boolean }>();
  private readonly fetching = new Set<Sha256>();
  private readonly stored = new Set<Sha256>();
  private readonly failures = new Map<Sha256, number>();
  private color = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private pointerTimer: ReturnType<typeof setTimeout> | undefined;
  private abort: AbortController | null = null;
  private stale = new Set<string>();
  /** Horloges de l'automate, en millisecondes. */
  private since = Date.now(); private sought = 0; private announced = 0; private checked = 0; private hostSeen = 0; private pinged = 0;
  private dirtyCheck = false;
  /** État soumis à la dernière vérification, en attente d'un accord. */
  private checkpoint: { hash: string; state: Workspace } | null = null;
  private rank = 0;
  private entered = false;
  private started: Promise<void> = Promise.resolve();

  constructor(private readonly secrets: RoomSecrets, private readonly mailbox: Mailbox, private readonly app: LiveApp, private readonly o: {
    connect(): Link; maxMembers: number; maxBytes: number; pace?: Partial<Pace>;
  }) {
    this.maxMembers = o.maxMembers;
    this.maxBytes = o.maxBytes;
    this.replica = new Replica(app.workspace());
  }
  private get pace(): Pace { return { ...PACE, ...this.o.pace }; }
  get active(): boolean { return this.phase === 'host' || this.phase === 'guest'; }

  /**
   * - `create` : hôte tout de suite. - `join` : échoue si personne ne répond.
   * - `resume` : retour après une fermeture ; devient hôte si le salon est vide.
   */
  async start(mode: 'create' | 'join' | 'resume'): Promise<void> {
    let settle!: { ok: () => void; no: (e: Error) => void };
    this.started = new Promise<void>((ok, no) => { settle = { ok, no }; });
    this.started.catch(() => undefined);
    this.settle = settle;
    this.mailbox.onreconnect = () => this.greet();
    await this.mailbox.subscribe((t) => void openSignal(this.secrets.key, t).then((m) => { if (m) return this.signal(m); }).catch((e: unknown) => this.notice(e)), (e) => this.notice(e));
    if (this.phase === 'closed') return;
    this.since = Date.now();
    this.mode = mode;
    this.timer = setInterval(() => this.tick(), this.pace.tick);
    if (mode === 'create') this.becomeHost(); else this.seek();
    await this.started;
  }
  private settle: { ok: () => void; no: (e: Error) => void } | null = null;
  private mode: 'create' | 'join' | 'resume' = 'join';

  /** Départ volontaire. L'hôte désigne son successeur, les autres restent ensemble. */
  async leave(): Promise<void> {
    if (this.phase === 'closed') return;
    if (this.active) this.flush();
    const host = this.phase === 'host';
    const next = host ? [...this.peers.values()].find((p) => p.joined)?.id ?? null : null;
    this.finish();
    if (this.entered) await this.app.backup('Sortie du salon').catch(() => undefined);
    for (const p of this.peers.values()) p.post({ type: 'bye', next });
    await Promise.all([...this.peers.values()].map((p) => p.close()));
    this.peers.clear();
    // Laisse partir les derniers messages avant de fermer la boîte.
    await this.mailbox.close();
  }
  private finish(error?: Error): void {
    this.phase = 'closed';
    clearInterval(this.timer); clearTimeout(this.flushTimer); clearTimeout(this.pointerTimer);
    this.abort?.abort();
    this.unlinkAll();
    this.members = []; this.presence.clear();
    if (error) this.settle?.no(error); else this.settle?.ok();
    this.settle = null;
    this.app.onChange(); this.app.onPresence();
  }
  private fail(text: string): void { this.finish(new Error(text)); void this.mailbox.close(); }

  /* --------------------------------------------------- modifications locales */

  /** À appeler après chaque modification locale. */
  changed(): void { if (this.active) this.flushTimer ??= setTimeout(() => this.flush(), this.pace.edit); }

  private flush(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (!this.active) return;
    const edit = this.replica.commit(this.app.workspace());
    if (!edit) return;
    if (this.phase === 'host') this.order(this.me, edit.n, edit.ops);
    else this.host()?.post({ type: 'edit', ...edit });
    void this.media();
  }

  /** Hôte : donne sa place à une modification, l'applique et la diffuse. Refusée, elle part vide pour libérer son auteur. */
  private order(by: string, n: number, ops: DeltaOp[]): void {
    let kept = ops;
    try {
      const next = applyLive(this.replica.server, ops);
      const size = songBytes(next);
      if (size > this.maxBytes && size > songBytes(this.replica.server)) {
        const text = `Son refusé : la musique dépasserait ${Math.round(this.maxBytes / 1048576)} Mo, la limite de ce salon. Une copie de votre version est gardée dans Projets.`;
        if (by === this.me) this.refused(text); else this.peers.get(by)?.post({ type: 'refused', text });
        kept = [];
      }
    } catch { kept = []; }
    this.display(this.replica.receive(kept, by === this.me ? n : null));
    for (const p of this.peers.values()) if (p.joined) p.post({ type: 'ops', by, n, ops: kept });
    this.dirtyCheck = true;
  }
  /** Le son refusé va disparaître de l'arrangement : une copie le garde. */
  private refused(text: string): void { this.app.onNotice('error', text); void this.app.backup('Son trop gros pour le salon').catch((e: unknown) => this.notice(e)); }
  private display(view: Workspace): void { if (view !== this.app.workspace()) this.app.show(view); }

  /* ------------------------------------------------------------- présence */

  /** À appeler quand le pointeur, la sélection ou l'activité change. */
  point(p: Presence): void {
    this.presence.set(this.me, p);
    this.stale.add(this.me);
    this.pointerTimer ??= setTimeout(() => {
      this.pointerTimer = undefined;
      if (this.phase === 'host') this.spread();
      else if (this.phase === 'guest' || this.phase === 'comparing') { this.stale.clear(); this.host()?.post({ type: 'me', p: this.presence.get(this.me) ?? IDLE }); }
    }, this.pace.pointer);
  }
  private spread(): void {
    const list = [...this.stale].flatMap((id): [string, Presence][] => { const p = this.presence.get(id); return p ? [[id, p]] : []; });
    this.stale.clear();
    if (list.length) for (const p of this.peers.values()) if (p.joined) p.post({ type: 'who', list: list.filter(([id]) => id !== p.id) });
  }
  rename(): void {
    if (this.phase === 'host') this.roster();
    else this.host()?.post({ type: 'name', name: this.app.name() });
  }

  /* ----------------------------------------------------------- rendez-vous */

  private async post(m: Omit<Signal, 'from'>): Promise<void> { await this.mailbox.post(await sealSignal(this.secrets.key, { ...m, from: this.me })); }
  private notice(e: unknown): void { if (this.phase !== 'closed') this.app.onNotice('error', e instanceof Error ? e.message : String(e)); }
  private greet(): void { if (this.phase === 'host') this.here(); else if (this.phase === 'seeking' || this.phase === 'lost') this.seek(); }
  private seek(): void { this.sought = Date.now(); void this.post({ to: null, kind: 'seek' }).catch((e: unknown) => this.notice(e)); }
  private here(): void { this.announced = Date.now(); void this.post({ to: null, kind: 'here', n: this.members.length }).catch((e: unknown) => this.notice(e)); }

  private async signal(m: Signal): Promise<void> {
    if (m.from === this.me || (m.to !== null && m.to !== this.me) || this.phase === 'closed') return;
    const looking = this.phase === 'seeking' || this.phase === 'lost';
    if (m.kind === 'seek' && this.phase === 'host') await this.invite(m.from);
    else if (m.kind === 'offer' && m.sdp && looking) {
      this.hostSeen = Date.now();
      const known = this.links.get(m.from);
      if (known?.offer === m.sdp) { if (known.answer) await this.post({ to: m.from, kind: 'answer', sdp: known.answer }); return; }
      this.unlink(m.from);
      const entry = this.link(m.from);
      entry.offer = m.sdp;
      entry.answer = (await entry.link.answer({ type: 'offer', sdp: m.sdp })).sdp;
      await this.post({ to: m.from, kind: 'answer', sdp: entry.answer });
    } else if (m.kind === 'answer' && m.sdp && this.phase === 'host') {
      const entry = this.links.get(m.from);
      if (!entry || entry.answered) return;
      entry.answered = true;
      await entry.link.accept({ type: 'answer', sdp: m.sdp });
    }
    else if (m.kind === 'full' && looking) {
      this.hostSeen = Date.now();
      if (this.phase === 'seeking') this.fail(`Ce salon est complet (${m.n ?? this.maxMembers} personnes au plus).`);
    } else if (m.kind === 'here') {
      if (looking) { this.hostSeen = Date.now(); if (!this.peers.size) this.seek(); }
      else if (this.phase === 'host') {
        const n = m.n ?? 1, mine = this.members.length;
        if (n > mine || (n === mine && m.from < this.me)) await this.yieldTo(); else this.here();
      }
    }
  }

  private async invite(id: string): Promise<void> {
    const known = this.links.get(id);
    if (known) { if (known.offer && !known.answered) await this.post({ to: id, kind: 'offer', sdp: known.offer }); return; }
    const old = this.peers.get(id);
    // Demande partie avant l'ouverture de la connexion, arrivée après.
    if (old && Date.now() - old.since < this.pace.seek * 2) return;
    // La même personne revient : son ancienne connexion est morte.
    if (old) this.drop(id);
    if (1 + this.peers.size + this.links.size >= this.maxMembers) { await this.post({ to: id, kind: 'full', n: this.maxMembers }); return; }
    const entry = this.link(id);
    entry.offer = (await entry.link.offer()).sdp;
    await this.post({ to: id, kind: 'offer', sdp: entry.offer });
  }
  private unlink(id: string): void { const l = this.links.get(id); this.links.delete(id); l?.link.cancel(); }
  private unlinkAll(): void { for (const id of [...this.links.keys()]) this.unlink(id); }

  private link(id: string): { link: Link; at: number; offer?: string; answer?: string; answered?: boolean } {
    const link = this.o.connect();
    const entry = { link, at: Date.now() };
    this.links.set(id, entry);
    link.opened.then(
      (wire) => { if (this.links.get(id)?.link !== link) { wire.close(); return; } this.links.delete(id); this.attach(id, wire); },
      (e: Error) => {
        if (this.links.get(id)?.link !== link) return;
        this.links.delete(id);
        if (this.phase === 'seeking') { if (!this.links.size) this.fail(e.message); } else if (this.phase === 'host') this.app.onNotice('error', `Une personne n'a pas pu entrer. ${e.message}`);
      },
    );
    return entry;
  }

  /* ------------------------------------------------------------ connexions */

  private host(): Peer | undefined { return this.phase === 'host' ? undefined : [...this.peers.values()][0]; }

  private attach(id: string, wire: Wire): void {
    // Un invité n'a qu'un hôte : la première connexion ouverte est la bonne.
    if (this.phase === 'closed' || (this.phase !== 'host' && this.peers.size)) { wire.close(); return; }
    if (this.phase !== 'host') this.unlinkAll();
    const peer: Peer = new Peer(id, wire, {
      partials: this.app.partials, stallMs: 20_000,
      onProgress: (p) => this.app.onProgress(p),
      // Seuls les sons de cette musique sont livrés.
      offer: async (sha) => (this.replica.server.project.assets[sha] || this.replica.view.project.assets[sha] ? this.app.assets.get(sha) : null),
      onMessage: (m) => { try { this.receive(peer, m); } catch (e) { this.notice(e); } },
      onClose: () => this.gone(peer),
    });
    this.peers.set(id, peer);
    if (this.phase !== 'host') peer.post({ type: 'join', v: LIVE_VERSION, name: this.app.name(), person: this.app.person() });
  }

  private gone(peer: Peer): void {
    if (this.peers.get(peer.id) !== peer || this.phase === 'closed') return;
    if (this.phase === 'host') this.drop(peer.id); else this.lose(null);
  }
  private drop(id: string): void {
    const p = this.peers.get(id);
    this.peers.delete(id);
    void p?.close();
    this.presence.delete(id);
    this.app.onPresence();
    this.roster();
  }

  /** Invité sans hôte. `next` : successeur désigné par l'hôte qui part. */
  private lose(next: string | null): void {
    if (this.phase === 'closed' || this.phase === 'lost') return;
    // Les dernières modifications restent dans l'état local ; elles seront raccordées au retour.
    clearTimeout(this.flushTimer); this.flushTimer = undefined;
    const guests = this.members.filter((m) => !m.host);
    this.rank = Math.max(0, guests.findIndex((m) => m.id === this.me));
    this.abort?.abort();
    for (const p of this.peers.values()) void p.close();
    this.peers.clear();
    this.unlinkAll();
    this.phase = 'lost';
    this.since = Date.now(); this.hostSeen = 0;
    this.members = []; this.presence.clear();
    this.app.onProgress(null); this.app.onChange(); this.app.onPresence();
    void this.app.backup('Connexion perdue').catch((e: unknown) => this.notice(e));
    if (next === this.me) this.becomeHost(); else this.seek();
  }

  private becomeHost(): void {
    this.unlinkAll();
    this.phase = 'host';
    this.replica = new Replica(this.app.workspace());
    // Salon neuf : son état de départ est la base. En reprise, la dernière base confirmée reste la bonne.
    if (this.mode === 'create' && !this.entered) this.app.persist(this.replica.server);
    this.entered = true;
    this.checkpoint = null;
    this.roster();
    this.here();
    this.settle?.ok(); this.settle = null;
    void this.media();
  }
  /** Un autre hôte tient déjà ce salon avec plus de monde : on le rejoint. */
  private async yieldTo(): Promise<void> {
    this.flush();
    for (const p of this.peers.values()) p.post({ type: 'bye', next: null });
    const old = [...this.peers.values()];
    this.peers.clear();
    this.phase = 'guest';
    this.lose(null);
    await Promise.all(old.map((p) => p.close()));
  }

  private roster(): void {
    const guests = [...this.peers.values()].filter((p) => p.joined);
    this.members = [{ id: this.me, person: this.app.person(), name: this.app.name(), color: this.color, host: true }, ...guests.map((p) => ({ id: p.id, person: p.person, name: p.name, color: p.color, host: false }))];
    for (const p of guests) p.post({ type: 'members', members: this.members });
    this.app.onChange();
  }

  private tick(): void {
    const now = Date.now(), pace = this.pace;
    for (const [id, { link, at }] of this.links) if (now - at > LINK_MS) { this.links.delete(id); link.cancel(); if (this.phase === 'seeking') { this.fail('La connexion directe n\'aboutit pas. Un pare-feu la bloque peut-être : essayez un autre réseau, ou ajoutez un serveur TURN dans les réglages.'); return; } }
    let dropped = false;
    for (const p of [...this.peers.values()]) if (now - p.heard > pace.lost) { if (this.phase === 'host') { this.drop(p.id); dropped = true; } else { this.lose(null); return; } }
    // Plus personne et plus de rendez-vous : c'est l'hôte lui-même qui est coupé du réseau.
    if (dropped && !this.peers.size && !this.mailbox.connected) { this.lose(null); return; }
    if (now - this.pinged > pace.lost / 4) { this.pinged = now; for (const p of this.peers.values()) p.post({ type: 'ping' }); }

    if (this.phase === 'host') {
      if (now - this.announced > pace.here) this.here();
      if (this.dirtyCheck && now - this.checked > pace.check) {
        this.checked = now; this.dirtyCheck = false;
        const targets = [...this.peers.values()].filter((p) => p.joined), server = this.replica.server;
        // Rien n'est envoyé si l'état a changé pendant le calcul : l'empreinte ne correspondrait plus.
        void workspaceHash(server).then((hash) => { if (this.replica.server === server) { this.checkpoint = { hash, state: server }; for (const p of targets) p.post({ type: 'check', hash }); } else this.dirtyCheck = true; });
      }
    } else if (this.phase === 'seeking' || this.phase === 'lost') {
      const waited = now - this.since;
      if (!this.peers.size && now - this.sought > pace.seek) this.seek();
      // Prendre la place de l'hôte n'est sûr que si le rendez-vous marche et que personne n'y a répondu.
      const free = now - this.hostSeen > pace.here * 1.3 && this.mailbox.connected && !this.links.size && !this.peers.size;
      if (this.phase === 'lost' ? free && waited > pace.takeover * (1 + this.rank * 0.7) : this.mode === 'resume' && free && waited > pace.takeover) this.becomeHost();
      else if (this.phase === 'seeking' && this.mode === 'join' && free && waited > pace.join) this.fail('Aucun salon ouvert avec ce code. Vérifiez le code, et que la personne qui l\'a créé est connectée.');
    }
  }

  /* -------------------------------------------------------------- messages */

  private receive(peer: Peer, m: Message): void {
    if (m.type === 'want' || m.type === 'sent' || m.type === 'refuse') {
      if (!Number.isInteger(m.id) || (m.type === 'want' && (!SHA_PATTERN.test(m.sha256) || !Number.isInteger(m.offset) || m.offset < 0 || m.offset % CHUNK_BYTES))) return;
      peer.transfers.receive(m);
      return;
    }
    if (m.type === 'ping') return;
    if (m.type === 'have') { if (Array.isArray(m.shas)) for (const s of m.shas) if (typeof s === 'string' && SHA_PATTERN.test(s)) peer.have.add(s); void this.pump(peer); return; }
    if (this.phase === 'host') this.fromGuest(peer, m); else this.fromHost(peer, m);
  }

  private fromGuest(peer: Peer, m: Message): void {
    if (m.type === 'join') {
      if (m.v !== LIVE_VERSION) { peer.post({ type: 'refused', text: 'Version différente de FreeBand. Rechargez les deux pages.' }); this.drop(peer.id); return; }
      this.flush();
      peer.name = cleanText(m.name, 40) || 'Invité';
      peer.person = personId(m.person);
      const taken = new Set([this.color, ...[...this.peers.values()].filter((p) => p.joined).map((p) => p.color)]);
      peer.color = Math.max(0, PEOPLE.findIndex((_, i) => !taken.has(i)));
      peer.joined = true;
      this.dirtyCheck = true;
      peer.post({ type: 'welcome', v: LIVE_VERSION, state: this.replica.server, members: [], max: this.maxMembers, maxBytes: this.maxBytes });
      this.roster();
      for (const id of this.presence.keys()) this.stale.add(id);
      this.spread();
      this.app.onNotice('info', `${peer.name} a rejoint le salon.`);
      void this.media();
      return;
    }
    if (!peer.joined) return;
    switch (m.type) {
      case 'edit': if (Number.isInteger(m.n)) { this.flush(); this.order(peer.id, m.n, isOps(m.ops) ? m.ops : []); void this.media(); } return;
      case 'me': this.presence.set(peer.id, parsePresence(m.p)); this.stale.add(peer.id); this.app.onPresence(); this.pointerTimer ??= setTimeout(() => { this.pointerTimer = undefined; this.spread(); }, this.pace.pointer); return;
      case 'name': peer.name = cleanText(m.name, 40) || 'Invité'; this.roster(); return;
      case 'agree': if (this.checkpoint?.hash === m.hash) { this.app.persist(this.checkpoint.state); this.checkpoint = null; } return;
      case 'resync': peer.post({ type: 'state', state: this.replica.server }); return;
      case 'bye': this.app.onNotice('info', `${peer.name} a quitté le salon.`); this.drop(peer.id); return;
    }
  }

  private fromHost(peer: Peer, m: Message): void {
    switch (m.type) {
      case 'welcome': void this.enter(peer, m).catch((e: unknown) => { this.notice(e); void this.leave(); }); return;
      case 'refused': if (this.phase === 'seeking') this.fail(cleanText(m.text, 300)); else this.refused(cleanText(m.text, 300)); return;
      case 'members': this.members = parseMembers(m.members); this.color = this.members.find((x) => x.id === this.me)?.color ?? this.color; for (const id of this.presence.keys()) if (!this.members.some((x) => x.id === id)) this.presence.delete(id); this.app.onChange(); this.app.onPresence(); return;
      case 'who': if (Array.isArray(m.list)) { for (const [id, p] of m.list) if (id !== this.me) this.presence.set(String(id), parsePresence(p)); this.app.onPresence(); } return;
      case 'bye': this.app.onNotice('info', m.next ? 'L\'hôte est parti. Le salon continue.' : 'Le salon change d\'hôte.'); this.lose(m.next); return;
    }
    if (this.phase !== 'guest' && this.phase !== 'comparing') return;
    if (m.type === 'ops' && isOps(m.ops)) {
      // Les modifications locales pas encore envoyées partent d'abord : la vue vaut alors serveur + attente.
      if (this.phase === 'guest') this.flush();
      const view = this.replica.receive(m.ops, m.by === this.me ? m.n : null);
      if (this.phase === 'guest') this.display(view);
      void this.media();
    } else if (m.type === 'check') {
      const server = this.replica.server;
      void workspaceHash(server).then((h) => {
        if (h === m.hash) { peer.post({ type: 'agree', hash: h }); if (this.phase === 'guest') this.app.persist(server); }
        else if (this.replica.server === server) peer.post({ type: 'resync' });
      });
    } else if (m.type === 'state') {
      if (this.phase === 'guest') this.flush();
      const view = this.replica.reset(parseState(m.state));
      if (this.phase === 'guest') this.display(view);
      void this.media();
    }
  }

  /** Entrée : reçoit l'état du salon, raccorde la version locale, puis envoie ce qui manque aux autres. */
  private async enter(peer: Peer, m: Extract<Message, { type: 'welcome' }>): Promise<void> {
    if (m.v !== LIVE_VERSION) { this.fail('Version différente de FreeBand. Rechargez les deux pages.'); return; }
    const state = parseState(m.state);
    this.maxMembers = Number(m.max) || this.maxMembers;
    this.maxBytes = Number(m.maxBytes) || this.maxBytes;
    this.replica = new Replica(state);
    this.phase = 'comparing';
    this.app.onChange();
    void this.media();
    const abort = (this.abort = new AbortController());
    this.point({ ...IDLE, doing: 'compare' });
    const chosen = await this.app.reconcile(() => this.replica.server, abort.signal);
    if (abort.signal.aborted || this.peers.get(peer.id) !== peer) return;
    if (!chosen) { await this.leave(); return; }
    this.replica.view = this.replica.server;
    this.phase = 'guest';
    this.entered = true;
    this.app.show(chosen);
    this.app.persist(this.replica.server);
    this.point(IDLE);
    this.settle?.ok(); this.settle = null;
    this.app.onChange();
    this.flush();
    void this.media();
  }

  /* ------------------------------------------------------------------ sons */

  /** Annonce les sons présents ici, et demande ceux qui manquent. */
  private async media(): Promise<void> {
    const wanted = new Set([...Object.keys(this.replica.server.project.assets), ...Object.keys(this.replica.view.project.assets)]);
    for (const sha of wanted) if (!this.stored.has(sha) && await this.app.assets.has(sha)) this.stored.add(sha);
    for (const p of this.peers.values()) {
      if (this.phase === 'host' && !p.joined) continue;
      const shas = [...wanted].filter((sha) => this.stored.has(sha) && !p.told.has(sha) && !p.have.has(sha));
      for (const sha of shas) p.told.add(sha);
      if (shas.length) p.post({ type: 'have', shas });
      void this.pump(p);
    }
  }
  private async pump(peer: Peer): Promise<void> {
    if (peer.pumping) return;
    peer.pumping = true;
    try {
      for (;;) {
        const next = Object.entries(this.replica.server.project.assets).find(([sha]) => peer.have.has(sha) && !this.stored.has(sha) && !this.fetching.has(sha));
        if (!next || this.peers.get(peer.id) !== peer) return;
        const [sha, meta] = next;
        this.fetching.add(sha);
        try {
          if (!(await this.app.assets.has(sha))) await this.app.assets.putVerified(sha, await peer.transfers.fetch({ sha256: sha, size: meta.size }, meta.name));
          this.stored.add(sha);
          this.app.onAsset(sha);
          void this.media();
        } catch {
          peer.have.delete(sha);
          const n = (this.failures.get(sha) ?? 0) + 1;
          this.failures.set(sha, n);
          if (n < 5) setTimeout(() => { peer.have.add(sha); void this.pump(peer); }, n * 5000);
        } finally { this.fetching.delete(sha); this.app.onProgress(null); }
      }
    } finally { peer.pumping = false; }
  }
}
