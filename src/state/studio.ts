import { AudioEngine } from '../audio/engine';
import { openMidi } from '../audio/midi';
import { EXPORT_FORMATS, type ExportFormat } from '../audio/formats';
import { canEncodeM4a, encodeM4a } from '../audio/m4a';
import { encodeMp3 } from '../audio/mp3';
import { canEncodeOgg, encodeOgg } from '../audio/ogg';
import { computePeaks, type Peaks } from '../audio/peaks';
import { micErrorMessage, Recorder } from '../audio/recorder';
import { renderMix, stemProject } from '../audio/render';
import { encodeWav } from '../audio/wav';
import { AuthSession, redirectUri } from '../gitlab/auth';
import { GitLabApi, normalizeHost } from '../gitlab/api';
import type { MergeRequest, RemoteProject, RemoteUser } from '../gitlab/provider';
import { safeFileName, SyncService, type RemoteLink } from '../gitlab/sync';
import * as cmd from '../model/commands';
import { createDemoProject, createProject, createTrack, TRACK_COLORS } from '../model/factory';
import type { Sound } from '../model/sounds';
import { newId } from '../model/ids';
import { workspaceHash } from '../model/hash';
import { mergeWorkspaces, pruneAssets, type Conflict } from '../model/merge';
import type { Annotation, AudioClip, Id, Instrument, MidiClip, Note, Project, Sha256, Ticks, TrackKind, Workspace } from '../model/schema';
import { roundSec, secondsToTicks, snapTicks, ticksPerBar } from '../model/time';
import { addPresets, parsePresets, presetsToJson, type Preset } from '../model/presets';
import { AUDIO_TYPES, cleanText, LIMITS, parseAnnotations, parseJson, parseProject } from '../model/validate';
import { compareWorkspaces, resolveWorkspaces, type Choice, type Row } from '../model/compare';
import { revert, share } from '../model/live';
import { credit, enroll } from '../model/people';
import { sameValue } from '../model/canonical';
import { IDLE, LiveRoom, songBytes, type Doing, type Member, type Phase, type Place, type Presence } from '../p2p/live';
import { DEFAULT_RELAYS, parseRelays, RelayMailbox } from '../p2p/mqtt';
import { idbPartials } from '../p2p/partials';
import { cleanRoomCode, GitLabMailbox, newRoomCode, roomSecrets } from '../p2p/room';
import { PeerSession, type IncomingDraft, type Wire } from '../p2p/session';
import { decodeDescription, DEFAULT_ICE, encodeDescription, parseIceServers, PeerLink } from '../p2p/webrtc';
import { openAssetStore, type AssetStore } from '../storage/assets';
import { backups, rooms, type Backup } from '../storage/backups';
import { exportBundle, importBundle } from '../storage/bundle';
import { db } from '../storage/db';
import { projects, snapshots, type ProjectEntry } from '../storage/projects';
import { Store } from './store';

export type SidePanel = 'track' | 'lyrics' | 'comments' | 'gitlab' | 'p2p' | null;
export type AssetState = 'loading' | 'ready' | 'missing' | 'error';

export interface Peer { id: string; name: string; safety: string; sameProject: boolean; ready: boolean }
export interface Settings {
  author: string;
  /** Identifiant de cette personne dans la liste des participants, tiré au hasard à la première visite. */
  person: string;
  /** Correction manuelle, en millisecondes, ajoutée à la latence annoncée. */
  latencyMs: number;
  countIn: number;
  inlineLimitMb: number;
  iceJson: string;
  /** Relais de rendez-vous des salons, un par ligne. */
  relays: string;
  /** Limites des salons que l'on crée. */
  roomPeople: number;
  roomMb: number;
  gitlabHost: string;
  clientId: string;
}

export interface State {
  ready: boolean;
  /** Écran « Mes projets ». Le dernier projet reste chargé derrière. */
  home: boolean;
  /** Première visite : le nom n'est pas encore connu. */
  welcome: boolean;
  /** Les sons de la musique ouverte se chargent. */
  opening: boolean;
  ws: Workspace;
  /** Brouillon reçu, écouté avant fusion. L'édition est alors suspendue. */
  preview: IncomingDraft | null;
  drafts: (IncomingDraft & { peer: string })[];
  canUndo: boolean;
  canRedo: boolean;
  track: Id | null;
  clips: ReadonlySet<Id>;
  openClip: Id | null;
  bottom: 'mixer' | 'piano' | 'play' | 'effects' | null;
  /** Presets d'effets de la personne, communs à tous ses projets. */
  presets: Preset[];
  side: SidePanel;
  lanes: Record<Id, string | undefined>;
  snap: number;
  pxPerBeat: number;
  playing: boolean;
  recording: boolean;
  metronome: boolean;
  /** Change quand la position bouge hors lecture. */
  cursor: Ticks;
  inputLevel: number;
  saved: 'saved' | 'saving' | 'error';
  assets: Record<Sha256, AssetState>;
  midi: string[] | null;
  notice: { kind: 'info' | 'error'; text: string } | null;
  busy: string | null;
  /** Avancée de l'action en cours, de 0 à 1. `null` : durée inconnue. */
  progress: number | null;
  conflicts: Conflict[];
  settings: Settings;
  user: RemoteUser | null;
  vault: boolean;
  link: RemoteLink | null;
  /** Projet distant proposé par un lien de partage. */
  shared: { host: string; path: string; branch: string } | null;
  peers: Peer[];
  room: { code: string; via: 'relay' | 'gitlab'; phase: Phase; me: string; members: Member[]; max: number; maxMb: number } | null;
  /** Salon proposé : reprise après une coupure, ou lien reçu. */
  rejoin: { code: string; via: 'relay' | 'gitlab'; why: 'back' | 'link' } | null;
  /** Deux versions à raccorder. `answer(null)` : rester hors du salon. */
  compare: { rows: Row[]; hasBase: boolean; answer: (choices: Record<string, Choice> | null) => void } | null;
  transfer: { label: string; received: number; total: number } | null;
}

const DEFAULTS: Settings = {
  relays: DEFAULT_RELAYS.join('\n'), roomPeople: 6, roomMb: 200,
  author: '', person: '', latencyMs: 0, countIn: 1, inlineLimitMb: 2, iceJson: JSON.stringify(DEFAULT_ICE, null, 2),
  gitlabHost: 'https://gitlab.com', clientId: (import.meta.env.VITE_GITLAB_CLIENT_ID as string | undefined) ?? '',
};
const HISTORY = 200;
/** Une étape d'annulation. Plusieurs segments quand quelqu'un d'autre a modifié le projet au milieu du geste. */
type Step = { from: Workspace; to: Workspace }[];
/** Au-delà, une coupure n'est plus un simple hoquet : on montre les écarts avant de raccorder. */
const BLIP_MS = 30_000;

/** Ce que font les autres, à part de l'état général : cela change plusieurs fois par seconde. */
export interface Others { members: Member[]; presence: ReadonlyMap<string, Presence>; clips: ReadonlyMap<Id, number> }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Relie le modèle, le moteur audio, le stockage et la collaboration. L'interface ne parle qu'à cette classe. */
export class Studio {
  readonly engine = new AudioEngine();
  readonly auth = new AuthSession();
  readonly store: Store<State>;
  readonly peaks = new Map<Sha256, Peaks>();
  /** Notes tenues, à part de l'état général : elles changent trop souvent pour redessiner tout l'écran. */
  readonly keysDown = new Store<{ pitches: ReadonlySet<number> }>({ pitches: new Set() });
  readonly others = new Store<Others>({ members: [], presence: new Map(), clips: new Map() });
  private readonly holding = new Map<number, Id>();
  private readonly buffers = new Map<Sha256, AudioBuffer>();
  private assetStore!: AssetStore;
  private past: Step[] = [];
  private future: Step[] = [];
  /** Dernier résultat d'un geste calculé depuis un état de départ figé. */
  private gesture: { key: string; result: Project } | null = null;
  private held = false;
  private claimed: Id = '';
  private unclaim: () => void = () => undefined;
  private lastEdit = { key: '', at: 0 };
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saveDue = 0;
  /** Le projet ouvert a été modifié, pas seulement ouvert. */
  private touched = true;
  private openingTimer: ReturnType<typeof setTimeout> | undefined;
  private engineTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private readonly sessions = new Map<string, PeerSession>();
  private room: LiveRoom | null = null;
  /** Salons quittés exprès : leur fermeture n'est pas une erreur. */
  private readonly left = new WeakSet<LiveRoom>();
  private lostAt = 0;
  private place: Place | null = null;
  private doing: { what: Doing; on: Id | null; at: number } = { what: 'idle', on: null, at: 0 };
  private presenceTimer: ReturnType<typeof setInterval> | undefined;
  private basing: Promise<void> = Promise.resolve();
  private shown: Presence = IDLE;
  private pendingLink: PeerLink | null = null;
  private recorder: Recorder | null = null;
  private take: { trackId: Id; start: Ticks; midi: Map<number, { tick: Ticks; velocity: number }>; notes: Note[] } | null = null;
  private clipboard: { trackId: Id; clip: AudioClip | MidiClip }[] = [];

  constructor() {
    this.store = new Store<State>({
      ready: false, home: true, welcome: false, opening: false, ws: { project: createProject(), annotations: {} }, preview: null, drafts: [], canUndo: false, canRedo: false,
      track: null, clips: new Set(), openClip: null, bottom: null, presets: [], side: 'track', lanes: {}, snap: 16, pxPerBeat: 28,
      playing: false, recording: false, metronome: false, cursor: 0, inputLevel: 0, saved: 'saved', assets: {}, midi: null,
      notice: null, busy: null, progress: null, conflicts: [], settings: DEFAULTS, user: null, vault: false, link: null, shared: null,
      peers: [], room: null, rejoin: null, compare: null, transfer: null,
    });
  }

  get state(): State { return this.store.get(); }
  /** Projet affiché et joué : le brouillon en pré-écoute, ou le projet local. */
  get project(): Project { return this.state.preview?.workspace.project ?? this.state.ws.project; }
  private set(p: Partial<State>): void { this.store.set(p); }

  /* ------------------------------------------------------------ démarrage */

  async boot(): Promise<void> {
    this.assetStore = (await openAssetStore()).store;
    const settings = { ...DEFAULTS, ...(await db.get<Partial<Settings>>('settings', 'user')) };
    this.set({ settings, welcome: !settings.author.trim(), vault: await this.auth.hasVault() });
    if (!settings.person) this.setSettings({ person: newId('per') });
    this.set({ presets: await this.readPresets().catch(() => []) });
    const last = await db.get<string>('settings', 'last-project');
    let ws: Workspace | null = null;
    if (last) try { ws = await projects.load(last); } catch (e) { this.notify('error', `Projet local illisible : ${message(e)}`); }
    if (ws) { this.open(ws, await db.get<RemoteLink>('links', ws.project.id) ?? null); this.touched = false; }
    // Le morceau d'exemple n'est offert qu'à la première visite : effacé, il ne revient pas.
    else if (last) this.openBlank();
    else this.open({ project: createDemoProject(), annotations: {} }, null);
    // Sur un petit écran, le panneau couvre tout l'arrangement : il reste fermé au départ.
    this.set({ ready: true, home: true, ...(matchMedia('(max-width: 900px)').matches ? { side: null } : {}) });

    addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void this.save(); this.showPresence(); });
    // L'onglet se ferme : l'hôte passe la main tout de suite au lieu de laisser les autres attendre.
    addEventListener('pagehide', () => { void this.room?.leave(); });
    addEventListener('beforeunload', (e) => { if (this.state.saved !== 'saved' || this.state.recording) e.preventDefault(); });
    this.readShareLink();
    addEventListener('hashchange', () => this.readShareLink());
    try {
      const fresh = await this.auth.completeOAuth();
      if (fresh || this.auth.restoreSession()) await this.refreshUser();
      if (fresh) this.set({ side: 'gitlab' });
    } catch (e) { this.notify('error', message(e)); }
  }

  private open(ws: Workspace, link: RemoteLink | null, keepRoom = false): void {
    if (!keepRoom && this.room) void this.leaveRoom();
    this.stop();
    this.past = []; this.future = [];
    // Les médias décodés prennent beaucoup de mémoire : ceux du projet précédent sont libérés.
    const used = new Set(Object.keys(ws.project.assets));
    this.engine.keepBuffers(used);
    for (const sha of this.buffers.keys()) if (!used.has(sha)) { this.buffers.delete(sha); this.peaks.delete(sha); }
    this.set({ assets: Object.fromEntries(Object.entries(this.state.assets).filter(([sha]) => used.has(sha))) });
    this.set({
      ws, link, preview: null, drafts: [], conflicts: [], canUndo: false, canRedo: false, clips: new Set(), openClip: null, lanes: {}, cursor: 0,
      bottom: this.state.bottom === 'piano' ? null : this.state.bottom,
      track: cmd.sortedTracks(ws.project)[0]?.id ?? null,
    });
    this.engine.seek(0);
    this.touched = true;
    this.set({ opening: true, home: false });
    this.projectChanged();
    this.checkOpening();
    this.scheduleSave();
    this.claim(ws.project.id);
    if (!keepRoom) void this.offerRejoin(ws.project.id);
  }
  /** Un verrou par projet : prévient quand un autre onglet a déjà ouvert le même. */
  private claim(id: Id): void {
    if (!navigator.locks || this.claimed === id) return;
    this.unclaim();
    this.claimed = id;
    void navigator.locks.request(`freeband-project-${id}`, { ifAvailable: true }, (lock) => {
      if (this.claimed !== id) return undefined;
      if (!lock) { this.claimed = ''; this.notify('info', 'Ce projet est déjà ouvert dans un autre onglet. Le dernier onglet enregistré gagne : fermez-en un.'); return undefined; }
      return new Promise<void>((resolve) => { this.unclaim = resolve; });
    });
  }

  notify(kind: 'info' | 'error', text: string): void { this.set({ notice: { kind, text } }); }
  dismiss(): void { this.set({ notice: null }); }
  /** Exécute une action longue. Une erreur devient un message, jamais une promesse perdue. */
  async run<T>(busy: string, action: () => Promise<T>): Promise<T | undefined> {
    if (this.state.busy) return undefined;
    this.set({ busy, notice: null });
    try { return await action(); } catch (e) { this.notify('error', message(e)); return undefined; } finally { this.set({ busy: null, progress: null }); }
  }
  patch(p: Partial<Pick<State, 'track' | 'clips' | 'openClip' | 'bottom' | 'side' | 'lanes' | 'snap' | 'pxPerBeat' | 'conflicts' | 'shared'>>): void { this.set(p); }

  setSettings(p: Partial<Settings>): void {
    const settings = { ...this.state.settings, ...p };
    this.set({ settings });
    void db.put('settings', 'user', settings);
  }

  /* --------------------------------------------------------------- édition */

  /** `key` regroupe les petits changements d'un même geste en une seule étape d'annulation. */
  edit(change: (p: Project) => Project, key = ''): void {
    this.editWorkspace((ws) => { const project = change(ws.project); return project === ws.project ? ws : { ...ws, project }; }, key);
  }
  /**
   * Geste calculé depuis `base`, l'état au début du geste. Seul l'écart avec le pas précédent est appliqué :
   * ce qu'une autre personne modifie pendant ce temps reste en place.
   */
  editFrom(base: Project, change: (p: Project) => Project, key: string): void {
    const from = this.gesture?.key === key ? this.gesture.result : base, to = change(base);
    this.gesture = { key, result: to };
    this.editWorkspace((ws) => {
      if (ws.project === from) return to === from ? ws : { ...ws, project: to };
      try { return revert(ws, { ...ws, project: from }, { ...ws, project: to }); } catch { return ws; }
    }, key);
  }
  private editWorkspace(change: (ws: Workspace) => Workspace, key = ''): void {
    if (this.state.preview) { this.notify('info', 'Pré-écoute en cours. Fusionnez ou quittez le brouillon pour modifier.'); return; }
    const before = this.state.ws;
    const ws = change(before);
    if (ws === before) return;
    const now = Date.now();
    if (!key || key !== this.lastEdit.key || (!key.startsWith('drag') && now - this.lastEdit.at > 900)) {
      this.past.push([{ from: before, to: ws }]);
      if (this.past.length > HISTORY) this.past.shift();
    } else {
      const step = this.past.at(-1)!, last = step.at(-1)!;
      if (last.to === before) last.to = ws; else step.push({ from: before, to: ws });
    }
    this.lastEdit = { key, at: now };
    this.did(/^(vol|pan)-/.test(key) ? 'mix' : this.held ? this.doing.what : 'edit', this.held ? this.doing.on : key === 'lyrics' ? null : this.state.track);
    this.future = [];
    // Hors de l'historique : annuler un changement ne retire personne de la liste.
    this.commit(credit(before, ws, this.self()));
  }
  private self(): { id: Id; name: string } { return { id: this.state.settings.person, name: cleanText(this.author(), 40) }; }
  /** État venu d'une fusion. L'historique est vidé : annuler une fusion déjà partagée effacerait le travail des autres au prochain envoi. */
  private replaceWorkspace(ws: Workspace): void {
    this.past = []; this.future = [];
    this.lastEdit = { key: '', at: 0 };
    this.commit(ws);
  }
  /** Pendant un glisser, le moteur attend la fin du geste : sinon la piste repartirait à chaque pixel. */
  beginGesture(what: Doing = 'edit', on: Id | null = this.state.track): void { this.held = true; this.did(what, on); }
  endGesture(): void { if (!this.held) return; this.held = false; this.projectChanged(); }

  private commit(ws: Workspace): void {
    this.touched = true;
    this.set({ ws, canUndo: this.past.length > 0, canRedo: this.future.length > 0 });
    this.projectChanged();
    this.scheduleSave();
    this.room?.changed();
  }
  /** Modification venue du salon. Hors de l'historique : on n'annule que son propre travail. */
  private receive(ws: Workspace): void {
    this.touched = true;
    this.set({ ws });
    this.projectChanged(true);
    this.scheduleSave();
  }
  undo(): void { this.travel(this.past, this.future); }
  redo(): void { this.travel(this.future, this.past); }
  /** Applique une étape à l'envers. L'étape inverse part de l'état obtenu, qui peut contenir le travail des autres. */
  private travel(source: Step[], target: Step[]): void {
    if (this.state.preview || this.state.recording || this.held) return;
    const step = source.pop();
    if (!step) return;
    this.lastEdit = { key: '', at: 0 };
    const before = this.state.ws;
    let ws = before;
    try { for (const { from, to } of [...step].reverse()) ws = revert(ws, to, from); } catch { this.notify('info', 'Cette étape ne peut plus être annulée : le projet a changé depuis.'); this.commit(before); return; }
    target.push([{ from: before, to: ws }]);
    this.commit(ws);
  }

  /** `later` : regroupe les changements reçus en rafale, pour ne pas relancer une piste à chaque message. */
  private projectChanged(later = false): void {
    const p = this.project;
    if (later) this.engineTimer ??= setTimeout(() => { this.engineTimer = undefined; if (!this.held) this.engine.setProject(this.project); }, 200);
    else if (!this.held) this.engine.setProject(p);
    for (const sha of Object.keys(p.assets)) if (!this.state.assets[sha]) void this.loadAsset(sha);
    const { track, openClip, clips } = this.state;
    const found = openClip ? cmd.findClip(p, openClip)?.clip : undefined;
    if (openClip && found?.kind !== 'midi') this.set({ openClip: null, bottom: this.state.bottom === 'piano' ? null : this.state.bottom });
    if (track && !cmd.findTrack(p, track)) this.set({ track: cmd.sortedTracks(p)[0]?.id ?? null });
    if ([...clips].some((id) => !cmd.findClip(p, id))) this.set({ clips: new Set([...clips].filter((id) => cmd.findClip(p, id))) });
  }

  /** `sound` : son de départ d'une piste d'instrument, qui lui donne aussi son nom. */
  addTrack(kind: TrackKind, sound?: Sound): Id {
    const { tracks } = this.state.ws.project;
    const names = { audio: 'Audio', instrument: 'Instrument', bus: 'Bus' };
    const n = tracks.filter((t) => t.kind === kind).length + 1;
    const track = createTrack(kind, sound?.name ?? `${names[kind]} ${n}`, cmd.nextOrder(tracks), tracks.length % TRACK_COLORS);
    if (sound) track.instrument = { ...sound.instrument, params: { ...sound.instrument.params } };
    this.edit((p) => cmd.addTrack(p, track));
    this.set({ track: track.id, side: 'track' });
    return track.id;
  }
  setInstrument(trackId: Id, instrument: Instrument): void { this.stopNotes(); this.edit((p) => cmd.updateTrack(p, trackId, { instrument: { ...instrument, params: { ...instrument.params } } })); this.did('sound', trackId); }

  /** Ouvre l'instrument à jouer, sur la piste choisie ou sur la première piste d'instrument. */
  togglePlayPanel(): void {
    if (this.state.bottom === 'play') { this.set({ bottom: null }); return; }
    const p = this.project;
    if (cmd.findTrack(p, this.state.track ?? '')?.kind !== 'instrument') {
      const first = cmd.sortedTracks(p).find((t) => t.kind === 'instrument');
      if (first) this.set({ track: first.id }); else this.addTrack('instrument');
    }
    this.set({ bottom: 'play' });
    // Le clic qui ouvre l'instrument autorise le son : la première note ne sera pas en retard.
    void this.engine.start().catch((e: unknown) => this.notify('error', `Son indisponible : ${message(e)}`));
  }

  addMidiClip(trackId: Id, at: Ticks): void {
    const bar = ticksPerBar(this.state.ws.project.tempo);
    const clip: MidiClip = { id: newId('clp'), kind: 'midi', name: 'Motif', start: Math.floor(at / bar) * bar, duration: bar * 2, muted: false, notes: [] };
    this.edit((p) => cmd.addClip(p, trackId, clip));
    this.openPiano(clip.id);
  }
  openPiano(clipId: Id): void { this.set({ openClip: clipId, bottom: 'piano', clips: new Set([clipId]) }); }

  deleteSelection(): void { const ids = this.state.clips; if (ids.size) this.edit((p) => cmd.removeClips(p, ids)); }
  splitSelection(at: Ticks = this.engine.position()): void {
    const { clips, track } = this.state;
    const ids = clips.size ? [...clips] : cmd.findTrack(this.state.ws.project, track ?? '')?.clips.map((c) => c.id) ?? [];
    this.edit((p) => ids.reduce((q, id) => cmd.splitClip(q, id, snapTicks(at, this.state.snap)), p));
  }
  duplicateSelection(): void {
    const added: Id[] = [];
    this.edit((p) => [...this.state.clips].reduce((q, id) => { const r = cmd.duplicateClip(q, id); added.push(r.id); return r.project; }, p));
    if (added.length) this.set({ clips: new Set(added) });
  }
  copySelection(): void {
    this.clipboard = [...this.state.clips].flatMap((id) => { const f = cmd.findClip(this.project, id); return f ? [{ trackId: f.track.id, clip: f.clip }] : []; });
  }
  get canPaste(): boolean { return this.clipboard.length > 0; }
  /** Colle sur les pistes d'origine, ou sur `onto` si la copie vient d'une seule piste du même genre. */
  paste(position: Ticks = this.engine.position(), onto: Id | null = null): void {
    if (!this.clipboard.length) return;
    const kind = cmd.findTrack(this.state.ws.project, onto ?? '')?.kind;
    const redirect = onto && new Set(this.clipboard.map((c) => c.trackId)).size === 1 && this.clipboard.every((c) => (c.clip.kind === 'audio' ? 'audio' : 'instrument') === kind) ? onto : null;
    const first = Math.min(...this.clipboard.map((c) => c.clip.start));
    const at = snapTicks(position, this.state.snap);
    const copies = this.clipboard.map((c) => ({ trackId: redirect ?? c.trackId, clip: cmd.cloneClip(c.clip, at + c.clip.start - first) }));
    this.edit((p) => copies.reduce((q, c) => (cmd.findTrack(q, c.trackId) ? cmd.addClip(q, c.trackId, c.clip) : q), p));
    this.set({ clips: new Set(copies.map((c) => c.clip.id)) });
  }

  /* --------------------------------------------------------------- médias */

  /** Ferme l'écran de chargement quand chaque son est prêt, ou n'arrivera pas. */
  private checkOpening(): void {
    if (!this.state.opening) return;
    clearTimeout(this.openingTimer);
    const used = this.state.ws.project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'audio' ? [this.state.assets[c.asset]] : [])));
    // Dans un salon, un son absent ici est en route depuis un autre membre.
    const coming = this.room ? used.some((a) => a === 'missing') : false;
    if (!coming && !used.some((a) => !a || a === 'loading')) { this.set({ opening: false }); return; }
    // Rien ne bouge depuis dix secondes : le studio s'ouvre quand même.
    this.openingTimer = setTimeout(() => this.skipLoading(), 10_000);
  }
  skipLoading(): void { clearTimeout(this.openingTimer); this.set({ opening: false }); }
  introduce(author: string): void { this.renameSelf(author); this.set({ welcome: false }); }

  private async loadAsset(sha: Sha256): Promise<void> {
    const mark = (s: AssetState) => { this.set({ assets: { ...this.state.assets, [sha]: s } }); this.checkOpening(); };
    mark('loading');
    const bytes = await this.assetStore.get(sha);
    if (!bytes) { mark('missing'); return; }
    try { await this.decode(sha, bytes); mark('ready'); } catch { mark('error'); }
  }
  private async decode(sha: Sha256, bytes: Uint8Array): Promise<AudioBuffer> {
    // Un contexte hors ligne décode sans geste de l'utilisateur.
    const buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice().buffer);
    this.buffers.set(sha, buffer);
    this.peaks.set(sha, computePeaks(buffer));
    this.engine.setBuffer(sha, buffer);
    return buffer;
  }
  private retryMissing(): void {
    const assets = Object.fromEntries(Object.entries(this.state.assets).filter(([, s]) => s === 'ready' || s === 'loading'));
    this.set({ assets });
    this.projectChanged();
  }

  /** Sur une piste audio, les fichiers se suivent. Sinon, chacun reçoit sa piste et tous commencent à `at`. */
  importFiles(files: Iterable<File>, trackId: Id | null, at: Ticks): Promise<void | undefined> {
    if (this.state.preview) { this.notify('info', 'Pré-écoute en cours. Fusionnez ou quittez le brouillon pour modifier.'); return Promise.resolve(); }
    this.did('import', trackId);
    return this.run('Import des fichiers', async () => {
      const onto = trackId && cmd.findTrack(this.state.ws.project, trackId)?.kind === 'audio' ? trackId : null;
      // Le préfixe `drag` réunit tous les fichiers en une seule étape d'annulation, quelle que soit la durée du décodage.
      const key = `drag-import-${newId('imp')}`;
      const added: Id[] = [], failed: string[] = [];
      let start = at;
      const importOne = async (file: File) => {
        const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
        if (!Object.hasOwn(AUDIO_TYPES, ext)) throw new Error(`${file.name} : format non pris en charge. Formats admis : ${Object.keys(AUDIO_TYPES).join(', ')}.`);
        if (file.size > LIMITS.assetBytes) throw new Error(`${file.name} dépasse 512 Mo.`);
        if (this.room?.active && songBytes(this.state.ws) + file.size > this.room.maxBytes) throw new Error(`${file.name} : la musique dépasserait ${Math.round(this.room.maxBytes / 1048576)} Mo, la limite de ce salon.`);
        const clip = await this.addAudio(new Uint8Array(await file.arrayBuffer()), file.name, ext, onto, start, 0, key);
        added.push(clip.id);
        if (onto) start += secondsToTicks(clip.durationSec, this.state.ws.project.tempo.bpm);
      };
      // Un fichier refusé n'empêche pas les autres d'entrer.
      for (const file of files) try { await importOne(file); } catch (e) { failed.push(message(e)); }
      if (added.length) this.set({ clips: new Set(added) });
      if (failed.length) throw new Error(failed.slice(0, 3).join(' ') + (failed.length > 3 ? ` Et ${failed.length - 3} autres fichiers refusés.` : ''));
    });
  }

  /** Fichiers lâchés sur la page : une archive ouvre son projet, le reste est du son. */
  /** « Importer », hors du studio : un projet s'ouvre, des sons forment un nouveau projet. */
  async importAsProject(files: File[]): Promise<void> {
    if (!files.length) return;
    if (!files.some((f) => /\.zip$/i.test(f.name))) { await this.save(); this.open({ project: createProject(files[0]!.name.replace(/\.[^.]+$/, '').slice(0, 120) || undefined), annotations: {} }, null); }
    this.importDropped(files, null, 0);
  }

  importDropped(files: File[], trackId: Id | null, at: Ticks): void {
    const zip = files.find((f) => /\.zip$/i.test(f.name));
    if (zip) void this.importArchive(zip);
    else if (files.length) void this.importFiles(files, trackId, at);
  }

  private async addAudio(bytes: Uint8Array, name: string, ext: string, trackId: Id | null, start: Ticks, offsetSec: number, key = ''): Promise<AudioClip> {
    const sha = await this.assetStore.put(bytes);
    let buffer = this.buffers.get(sha);
    try { buffer ??= await this.decode(sha, bytes); } catch { throw new Error(`${name} : ce navigateur ne sait pas décoder ce fichier.`); }
    this.set({ assets: { ...this.state.assets, [sha]: 'ready' } });
    const clean = cleanText(name, 120) || 'prise';
    const title = clean.replace(/\.[^.]+$/, '');
    const { tracks } = this.state.ws.project;
    const fresh = trackId && cmd.findTrack(this.state.ws.project, trackId)?.kind === 'audio' ? null : createTrack('audio', title.slice(0, 80), cmd.nextOrder(tracks), tracks.length % TRACK_COLORS);
    const target = fresh?.id ?? trackId!;
    const offset = roundSec(Math.min(offsetSec, Math.max(0, buffer.duration - 0.01)));
    const clip: AudioClip = {
      id: newId('clp'), kind: 'audio', name: title, start: Math.round(start), muted: false, asset: sha,
      offsetSec: offset, durationSec: roundSec(buffer.duration - offset), gainDb: 0, fadeInSec: 0, fadeOutSec: 0,
    };
    const meta = { name: clean, ext, mime: AUDIO_TYPES[ext]!, size: bytes.length, durationSec: roundSec(buffer.duration), sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
    this.edit((p) => cmd.addClip({ ...(fresh ? cmd.addTrack(p, fresh) : p), assets: { ...p.assets, [sha]: meta } }, target, clip), key);
    this.set({ track: target, clips: new Set([clip.id]) });
    // Demande au navigateur de ne pas effacer les prises quand le disque manque de place.
    void navigator.storage?.persist?.();
    return clip;
  }

  /* ------------------------------------------------------------ transport */

  async togglePlay(): Promise<void> { if (this.state.playing) await this.stopAll(); else await this.play(); }
  async play(): Promise<void> {
    try { await this.engine.play(this.engine.position()); this.set({ playing: true }); } catch (e) { this.notify('error', `Lecture impossible : ${message(e)}`); }
  }
  private stop(): void {
    this.engine.stop();
    if (this.state.playing) this.set({ playing: false, cursor: this.engine.position() });
  }
  async stopAll(): Promise<void> { if (this.state.recording) await this.stopRecording(); else this.stop(); }
  seek(tick: Ticks): void { if (this.state.recording) return; this.engine.seek(Math.max(0, tick)); this.set({ cursor: Math.max(0, tick) }); }
  setMetronome(on: boolean): void { this.engine.metronome = on; this.set({ metronome: on }); }

  /* -------------------------------------------------------- enregistrement */

  async toggleRecord(): Promise<void> { if (this.state.recording) await this.stopRecording(); else await this.startRecording(); }

  private async startRecording(): Promise<void> {
    if (this.state.preview) return;
    let track = cmd.findTrack(this.state.ws.project, this.state.track ?? '');
    if (!track || track.kind === 'bus') track = cmd.findTrack(this.state.ws.project, this.addTrack('audio'))!;
    this.stop();
    try {
      const ctx = await this.engine.start();
      if (track.kind === 'audio') this.recorder = await Recorder.open(ctx, { onLevel: (inputLevel) => this.set({ inputLevel }) });
      else if (!this.state.midi?.length) this.set({ bottom: 'play' });
      const start = Math.round(this.engine.position());
      this.take = { trackId: track.id, start, midi: new Map(), notes: [] };
      const at = await this.engine.play(start, { countInBars: this.state.settings.countIn, linear: true });
      this.recorder?.start(at);
      this.set({ playing: true, recording: true });
    } catch (e) {
      this.recorder?.close();
      this.recorder = null; this.take = null;
      this.notify('error', track.kind === 'audio' ? micErrorMessage(e) : message(e));
    }
  }

  private async stopRecording(): Promise<void> {
    const take = this.take, recorder = this.recorder;
    if (!take) return;
    const latency = this.engine.monitoringLatency() + (recorder?.inputLatency ?? 0) + this.state.settings.latencyMs / 1000;
    const end = this.engine.position();
    for (const pitch of [...take.midi.keys()]) this.midiOff(pitch);
    this.take = null; this.recorder = null;
    this.stop();
    this.set({ recording: false, inputLevel: 0 });
    if (recorder) {
      await this.run('Enregistrement de la prise', async () => {
        const pcm = await recorder.stop(Math.max(0, latency));
        recorder.close();
        if (!pcm) throw new Error('Aucun son capté : la prise est trop courte ou l\'entrée est muette.');
        const n = (cmd.findTrack(this.state.ws.project, take.trackId)?.clips.length ?? 0) + 1;
        // Tout est gardé dans le fichier ; seul `offsetSec` compense la latence. La correction reste donc modifiable.
        await this.addAudio(encodeWav(pcm.channels, pcm.sampleRate, 'pcm24'), `Prise ${n}.wav`, 'wav', take.trackId, take.start, Math.max(0, latency));
      });
    } else if (take.notes.length) {
      const bar = ticksPerBar(this.state.ws.project.tempo);
      const last = Math.max(end - take.start, ...take.notes.map((n) => n.tick + n.duration));
      const clip: MidiClip = { id: newId('clp'), kind: 'midi', name: 'Prise MIDI', start: take.start, duration: Math.max(1, Math.ceil(last / bar) * bar), muted: false, notes: take.notes };
      // La piste a pu être supprimée par quelqu'un d'autre pendant la prise.
      const onto = cmd.findTrack(this.state.ws.project, take.trackId) ? take.trackId : this.addTrack('instrument');
      this.edit((p) => cmd.addClip(p, onto, clip));
      // L'instrument reste ouvert pour refaire une prise.
      if (this.state.bottom === 'play') this.set({ clips: new Set([clip.id]) }); else this.openPiano(clip.id);
    } else this.notify('info', 'Aucune note reçue. Jouez sur l\'instrument à l\'écran, au clavier de l\'ordinateur ou sur un clavier MIDI.');
  }

  async connectMidi(): Promise<void> {
    try {
      await this.engine.start();
      await openMidi({
        noteOn: (pitch, velocity) => this.midiOn(pitch, velocity), noteOff: (pitch) => this.midiOff(pitch),
        onDevices: (midi) => this.set({ midi }),
      });
      if (!this.state.midi?.length) this.notify('info', 'Accès MIDI accordé, mais aucun appareil n\'est branché.');
    } catch (e) { this.notify('error', message(e)); }
  }
  /** Jeu à l'écran ou au clavier de l'ordinateur : même chemin que le MIDI, donc enregistrable de la même façon. */
  playNote(pitch: number, velocity: number): void {
    const { ctx } = this.engine;
    if (ctx?.state === 'running') { this.midiOn(pitch, velocity); return; }
    this.light(pitch, true);
    void this.engine.start().then(() => { if (this.keysDown.get().pitches.has(pitch)) this.midiOn(pitch, velocity); }, (e: unknown) => this.notify('error', `Son indisponible : ${message(e)}`));
  }
  stopNote(pitch: number): void { this.midiOff(pitch); }
  stopNotes(): void { for (const pitch of [...this.keysDown.get().pitches]) this.midiOff(pitch); }
  private light(pitch: number, on: boolean): void {
    const pitches = new Set(this.keysDown.get().pitches);
    if (on) pitches.add(pitch); else pitches.delete(pitch);
    this.keysDown.set({ pitches });
  }

  private midiOn(pitch: number, velocity: number): void {
    const target = this.take?.trackId ?? this.state.track;
    this.light(pitch, true);
    if (target) {
      const old = this.holding.get(pitch);
      if (old) this.engine.noteOff(old, pitch);
      // La piste est retenue : changer de piste avec une touche enfoncée ne laisse pas la note bloquée.
      this.holding.set(pitch, target);
      this.engine.noteOn(target, pitch, velocity);
    }
    if (this.take && this.engine.playing) this.take.midi.set(pitch, { tick: Math.round(this.engine.position()) - this.take.start, velocity });
  }
  private midiOff(pitch: number): void {
    const target = this.holding.get(pitch);
    this.holding.delete(pitch);
    this.light(pitch, false);
    if (target) this.engine.noteOff(target, pitch);
    const on = this.take?.midi.get(pitch);
    if (!this.take || !on) return;
    this.take.midi.delete(pitch);
    // Note jouée et lâchée pendant le décompte : un échauffement, pas la prise.
    if (this.engine.position() <= this.take.start) return;
    const tick = Math.max(0, on.tick);
    this.take.notes.push({ id: newId('n'), tick, pitch, velocity: on.velocity, duration: Math.max(1, Math.round(this.engine.position()) - this.take.start - tick) });
  }
  async audition(trackId: Id, pitch: number): Promise<void> {
    await this.engine.start();
    this.engine.noteOn(trackId, pitch, 96);
    setTimeout(() => this.engine.noteOff(trackId, pitch), 220);
  }

  /* --------------------------------------------------------- commentaires */

  private annotate(change: (a: Record<Id, Annotation>) => Record<Id, Annotation>): void { this.editWorkspace((ws) => ({ ...ws, annotations: change(ws.annotations) })); }
  addAnnotation(text: string): void {
    const clean = cleanText(text, 4000, true);
    if (!clean) return;
    const a = cmd.createAnnotation(this.engine.position(), this.state.track, this.author(), clean);
    this.annotate((all) => ({ ...all, [a.id]: a }));
    for (const s of this.sessions.values()) if (s.ready) s.sendAnnotation(a);
  }
  updateAnnotation(id: Id, change: (a: Annotation) => Annotation): void {
    this.annotate((all) => (all[id] ? { ...all, [id]: { ...change(all[id]), updatedAt: Date.now() } } : all));
    const a = this.state.ws.annotations[id];
    if (a) for (const s of this.sessions.values()) if (s.ready) s.sendAnnotation(a);
  }
  replyTo(id: Id, text: string): void {
    const clean = cleanText(text, 4000, true);
    if (clean) this.updateAnnotation(id, (a) => ({ ...a, replies: [...a.replies, { id: newId('rep'), author: this.author(), text: clean, createdAt: Date.now() }] }));
  }
  removeAnnotation(id: Id): void { this.annotate((all) => { const { [id]: _, ...rest } = all; return rest; }); }
  private author(): string { return cleanText(this.state.settings.author, 80) || this.state.user?.name || 'Anonyme'; }

  /* ----------------------------------------------------- sauvegarde locale */

  private scheduleSave(): void {
    this.set({ saved: 'saving' });
    clearTimeout(this.saveTimer);
    // Dans un salon, les changements peuvent se suivre sans pause : l'attente est bornée.
    this.saveDue ||= Date.now() + 5000;
    this.saveTimer = setTimeout(() => void this.save(), Math.max(0, Math.min(700, this.saveDue - Date.now())));
  }
  save(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.saveDue = 0;
    // Rien à écrire. Un projet vide jamais modifié n'apparaît pas dans la liste.
    if (this.state.saved === 'saved') return this.saving;
    const { ws } = this.state, { touched } = this;
    this.saving = this.saving.then(async () => {
      try {
        await projects.save(ws, touched);
        await db.put('settings', 'last-project', ws.project.id);
        if (this.state.ws === ws) this.set({ saved: 'saved' });
      } catch (e) {
        this.set({ saved: 'error' });
        this.notify('error', `Sauvegarde locale impossible : ${message(e)}. Exportez le projet.`);
      }
    });
    return this.saving;
  }
  listProjects(): Promise<ProjectEntry[]> { return projects.list(); }
  async openLocal(id: Id, home = false): Promise<void> {
    await this.run('Ouverture', async () => {
      await this.save();
      const ws = await projects.load(id);
      if (!ws) throw new Error('Projet introuvable sur cet appareil.');
      this.open(ws, await db.get<RemoteLink>('links', id) ?? null);
      this.touched = false;
      if (home) this.set({ home });
    });
  }
  /** Charge un projet sans quitter « Mes projets », pour l'exporter. */
  async select(id: Id): Promise<boolean> {
    if (id !== this.state.ws.project.id) await this.openLocal(id, true);
    return id === this.state.ws.project.id;
  }
  /** Projet vide, gardé hors de la liste tant que rien n'y est fait. */
  private openBlank(): void {
    this.open({ project: createProject(), annotations: {} }, null);
    clearTimeout(this.saveTimer);
    this.saveDue = 0;
    this.set({ saved: 'saved' });
  }
  /** Retour à « Mes projets ». Un salon en cours reste ouvert. */
  async goHome(): Promise<void> {
    this.stopNotes();
    await this.stopAll();
    await this.save();
    this.set({ home: true });
  }
  /** Entre dans le studio, sans recharger le projet s'il est déjà ouvert. */
  async enter(id: Id): Promise<void> {
    if (id === this.state.ws.project.id) this.set({ home: false }); else await this.openLocal(id);
  }
  async setCover(id: Id, cover: string | null): Promise<void> {
    if (id !== this.state.ws.project.id) { await projects.setCover(id, cover); return; }
    this.edit((p) => cmd.setCover(p, cover));
    await this.save();
  }
  async newProject(): Promise<void> { await this.save(); this.open({ project: createProject(), annotations: {} }, null); this.addTrack('audio'); }
  async removeProject(id: Id): Promise<void> {
    if (id === this.state.ws.project.id) {
      await this.leaveRoom();
      this.openBlank();
      this.set({ home: true });
      // Une écriture déjà lancée ferait revenir le projet.
      await this.saving;
    }
    await projects.remove(id);
  }

  /** Sons cités en mémoire, annulations et presse-papiers compris. */
  private inUse(): Set<Sha256> {
    const used = new Set(this.clipboard.flatMap((c) => (c.clip.kind === 'audio' ? [c.clip.asset] : [])));
    const states = [this.state.ws, ...this.state.drafts.map((d) => d.workspace), ...[...this.past, ...this.future].flatMap((s) => s.flatMap((x) => [x.from, x.to]))];
    for (const ws of states) for (const sha of Object.keys(ws.project.assets)) used.add(sha);
    return used;
  }
  private backup(reason: string): Promise<void> { return backups.save(this.normalized(), reason, this.maxSongBytes(), this.assetStore, this.inUse()); }
  private maxSongBytes(): number { return this.room?.maxBytes ?? this.state.settings.roomMb * 1048576; }
  listBackups(): Promise<Backup[]> { return backups.list(); }
  removeBackup(key: string): Promise<void> { return backups.remove(key, this.assetStore, this.inUse()); }
  /** Ouvre une copie comme un projet à part : le projet actuel ne change pas. */
  async openBackup(key: string): Promise<void> {
    await this.run('Ouverture de la copie', async () => {
      const ws = await backups.load(key);
      if (!ws) throw new Error('Copie introuvable sur cet appareil.');
      await this.save();
      this.open({ ...ws, project: { ...ws.project, id: createProject().id, name: cleanText(`${ws.project.name} (copie)`, 120) } }, null);
    });
  }

  /* --------------------------------------------------------------- export */

  private async readPresets(): Promise<Preset[]> {
    const saved = await db.get<string>('settings', 'presets');
    return saved ? parsePresets(parseJson(saved)) : [];
  }
  /** Relit la liste avant de l'écrire : un autre onglet a pu y ajouter les siens. */
  private async changePresets(change: (list: Preset[]) => Preset[]): Promise<void> {
    const presets = change(await this.readPresets());
    if (presets.length) await db.put('settings', 'presets', presetsToJson(presets)); else await db.delete('settings', 'presets');
    this.set({ presets });
  }
  async savePreset(p: Preset): Promise<void> {
    try { await this.changePresets((list) => addPresets(list, [p])); this.notify('info', `Preset « ${p.name} » enregistré dans ce navigateur.`); } catch (e) { this.notify('error', message(e)); }
  }
  async removePreset(name: string): Promise<void> {
    try { await this.changePresets((list) => list.filter((p) => p.name !== name)); } catch (e) { this.notify('error', message(e)); }
  }
  async importPresets(files: readonly File[]): Promise<void> {
    await this.run('Import des presets', async () => {
      const added: Preset[] = [];
      for (const f of files) {
        if (f.size > 4 * 1048576) throw new Error(`${f.name} : fichier trop gros pour des presets.`);
        try { added.push(...parsePresets(parseJson(await f.text()))); } catch (e) { throw new Error(`${f.name} : ${message(e)}`); }
      }
      if (!added.length) return;
      await this.changePresets((list) => addPresets(list, added));
      this.notify('info', added.length > 1 ? `${added.length} presets importés.` : `Preset « ${added[0]!.name} » importé.`);
    });
  }
  exportPresets(list: readonly Preset[]): void {
    download(new TextEncoder().encode(presetsToJson(list)), `${list.length === 1 ? safeFileName(list[0]!.name) : 'mes-presets'}.preset.json`, 'application/json');
  }

  /** Attend que chaque son soit lu, ou déclaré absent. */
  private async soundsReady(): Promise<void> {
    while (Object.values(this.state.assets).includes('loading')) await new Promise((r) => setTimeout(r, 50));
  }

  async exportMix(o: { format: ExportFormat; normalizeDb: number | null; loopOnly: boolean; stems: boolean }): Promise<void> {
    await this.run('Rendu', async () => {
      const p = this.project;
      if (o.format === 'ogg' && !(await canEncodeOgg())) throw new Error('Ce navigateur ne sait pas écrire d\'OGG. Choisissez MP3.');
      if (o.format === 'm4a' && !(await canEncodeM4a())) throw new Error('Ce navigateur ne sait pas écrire de M4A. Choisissez MP3.');
      await this.soundsReady();
      const { ext, mime } = EXPORT_FORMATS.find((f) => f.id === o.format)!;
      const range = o.loopOnly ? { fromTick: p.loop.start, toTick: p.loop.end, tailSec: 0 } : {};
      const jobs = o.stems
        ? cmd.sortedTracks(p).filter((t) => t.clips.length).map((t) => ({ name: `${safeFileName(p.name)}-${safeFileName(t.name)}`, project: stemProject(p, t.id), normalize: null }))
        : [{ name: safeFileName(p.name), project: p, normalize: o.normalizeDb }];
      if (!jobs.length) throw new Error('Rien à exporter : aucune piste ne contient de clip.');
      for (const [i, job] of jobs.entries()) {
        this.set({ progress: i / jobs.length, busy: jobs.length > 1 ? `Rendu ${i + 1} sur ${jobs.length}` : 'Rendu' });
        const r = await renderMix(job.project, (sha) => this.buffers.get(sha), { ...range, normalizeDb: job.normalize, onProgress: (x) => this.set({ progress: (i + x) / jobs.length }) });
        this.set({ busy: 'Encodage du fichier' });
        const bytes = o.format === 'ogg' ? await encodeOgg(r.channels) : o.format === 'm4a' ? await encodeM4a(r.channels) : o.format === 'mp3' ? await encodeMp3(r.channels) : encodeWav(r.channels, r.sampleRate, o.format);
        download(bytes, `${job.name}.${ext}`, mime);
      }
    });
  }
  async exportArchive(): Promise<void> {
    await this.run('Export du projet', async () => {
      const { bytes, missing } = await exportBundle(this.normalized(), this.assetStore);
      download(bytes, `${safeFileName(this.state.ws.project.name)}.freeband.zip`, 'application/zip');
      if (missing.length) this.notify('info', `${missing.length} média(s) absent(s) de cet appareil ne sont pas dans le fichier.`);
    });
  }
  async importArchive(file: File): Promise<void> {
    await this.run('Import du projet', async () => {
      const ws = await importBundle(new Uint8Array(await file.arrayBuffer()), this.assetStore);
      await this.save();
      this.open(ws, await db.get<RemoteLink>('links', ws.project.id) ?? null);
      this.retryMissing();
    });
  }

  /** État tel qu'un destinataire le relira : même contenu, même empreinte des deux côtés. */
  private normalized(): Workspace {
    const { project, annotations } = this.state.ws;
    return { project: pruneAssets(parseProject(project)), annotations: parseAnnotations(annotations) };
  }

  /* --------------------------------------------------------------- GitLab */

  api(host = this.auth.credentials?.host ?? this.state.settings.gitlabHost): GitLabApi {
    // Le jeton ne part que vers l'instance qui l'a émis.
    return new GitLabApi(host, async () => (this.auth.credentials?.host === normalizeHost(host) ? this.auth.token() : null));
  }
  private syncService(host = this.state.link?.host): SyncService {
    return new SyncService(this.api(host), this.assetStore, snapshots, {
      inlineLimit: this.state.settings.inlineLimitMb * 1024 * 1024, onProgress: (busy) => this.set({ busy }),
    });
  }
  private async setLink(link: RemoteLink | null): Promise<void> {
    this.set({ link });
    const { id } = this.state.ws.project;
    if (link) await db.put('links', id, link); else await db.delete('links', id);
  }
  private needLink(): RemoteLink { const l = this.state.link; if (!l) throw new Error('Liez d\'abord ce projet à un dépôt.'); return l; }

  private async refreshUser(): Promise<void> {
    try { this.set({ user: await this.api().currentUser() }); } catch (e) { this.set({ user: null }); throw e; }
  }
  connectPat(host: string, token: string): Promise<void | undefined> {
    return this.run('Connexion', async () => { this.auth.usePat(host, token); this.setSettings({ gitlabHost: normalizeHost(host) }); await this.refreshUser(); });
  }
  connectOAuth(host: string, clientId: string): Promise<void | undefined> {
    return this.run('Redirection vers GitLab', async () => { this.setSettings({ gitlabHost: normalizeHost(host), clientId }); await this.save(); await this.auth.beginOAuth(host, clientId); });
  }
  remember(passphrase: string): Promise<void | undefined> {
    return this.run('Chiffrement', async () => { await this.auth.rememberWith(passphrase); this.set({ vault: true }); this.notify('info', 'Jeton gardé, chiffré sur cet appareil.'); });
  }
  unlock(passphrase: string): Promise<void | undefined> { return this.run('Déverrouillage', async () => { await this.auth.unlock(passphrase); await this.refreshUser(); }); }
  async logout(): Promise<void> { await this.auth.logout(); this.set({ user: null, vault: false }); }

  searchRemote(search: string): Promise<RemoteProject[]> { return this.api().listProjects(search); }

  createRepository(name: string, visibility: 'private' | 'public'): Promise<void | undefined> {
    return this.run('Création du dépôt', async () => {
      const sync = this.syncService(this.auth.credentials?.host);
      const remote = await sync.provider.createProject(name, visibility);
      await this.setLink(sync.link(remote, 'main'));
      await this.pushNow('Première version');
    });
  }
  /** Ouvre un dépôt : clone, ou reprise si le même projet est déjà ouvert ici. */
  openRemote(remote: RemoteProject, branch = remote.defaultBranch ?? 'main', host?: string): Promise<void | undefined> {
    return this.run('Ouverture du dépôt', async () => {
      const sync = this.syncService(host);
      await this.save();
      const { workspace, link } = await sync.clone(remote, branch);
      const local = await projects.load(workspace.project.id).catch(() => null);
      // Une copie locale existe : elle est fusionnée, pas remplacée.
      const known = await db.get<RemoteLink>('links', workspace.project.id);
      const base = known?.baseHash ? await snapshots.get(known.baseHash) : null;
      const merged = local ? mergeWorkspaces(base, local, workspace) : { workspace, conflicts: [] };
      this.open(merged.workspace, link);
      this.set({ conflicts: merged.conflicts });
      await this.setLink(link);
      await this.fetchMedia(sync, link);
    });
  }
  private async fetchMedia(sync: SyncService, link: RemoteLink): Promise<void> {
    if (!link.baseCommit) return;
    const { failed } = await sync.fetchAssets(link.projectId, link.baseCommit, this.state.ws);
    this.retryMissing();
    if (failed.length) this.notify('error', `${failed.length} média(s) non récupéré(s) : ${failed[0]!.reason}`);
  }
  /** Récupère, fusionne, puis envoie. S'arrête avant l'envoi si des conflits sont à relire. */
  synchronize(messageText: string): Promise<void | undefined> {
    return this.run('Synchronisation', async () => {
      const sync = this.syncService();
      const link = this.needLink();
      const r = await sync.pull(link, this.normalized());
      if (r.status === 'updated') {
        this.replaceWorkspace(r.workspace);
        await this.setLink(r.link);
        await this.fetchMedia(sync, r.link);
        if (r.conflicts.length) { this.set({ conflicts: r.conflicts }); this.notify('info', 'Changements récupérés. Relisez les conflits, puis synchronisez de nouveau pour envoyer.'); return; }
      }
      if (!this.state.user) { this.notify('info', r.status === 'updated' ? 'Changements récupérés.' : 'Déjà à jour. Connectez-vous pour envoyer vos changements.'); return; }
      await this.pushNow(messageText || 'Mise à jour');
    });
  }
  private async pushNow(text: string): Promise<void> {
    const r = await this.syncService().push(this.needLink(), this.normalized(), text);
    await this.setLink(r.link);
    this.set({ conflicts: [] });
    this.notify('info', r.status === 'pushed' ? `Version envoyée.${r.packaged ? ` ${r.packaged} média(s) dans le registre de paquets.` : ''}` : 'Rien à envoyer : le dépôt est à jour.');
  }
  propose(o: { branch: string; title: string; description: string }): Promise<MergeRequest | undefined> {
    return this.run('Ouverture de la Merge Request', async () => {
      const link = this.needLink();
      const target = link.upstream ? { projectId: link.upstream.projectId, branch: link.upstream.branch } : { projectId: link.projectId, branch: (await this.api(link.host).getProject(link.projectId)).defaultBranch ?? 'main' };
      const r = await this.syncService().propose(link, this.normalized(), { ...o, target });
      await this.setLink(r.link);
      return r.mr;
    });
  }
  forkRemote(): Promise<void | undefined> {
    return this.run('Création du fork', async () => {
      const link = this.needLink();
      const fork = await this.api(link.host).forkProject(link.projectId);
      await this.setLink({ ...link, projectId: fork.id, path: fork.path, webUrl: fork.webUrl, upstream: { projectId: link.projectId, path: link.path, branch: link.branch } });
      this.notify('info', `Vous travaillez maintenant sur ${fork.path}.`);
    });
  }
  switchBranch(branch: string): Promise<void | undefined> {
    return this.run('Changement de branche', async () => {
      const link = this.needLink();
      const sync = this.syncService(link.host);
      const mine = this.normalized();
      if (await workspaceHash(mine) !== link.baseHash) throw new Error('Des changements locaux ne sont pas envoyés. Synchronisez avant de changer de branche.');
      const { workspace, link: next } = await sync.clone({ id: link.projectId, path: link.path, name: '', webUrl: link.webUrl, defaultBranch: null, forkedFrom: null }, branch);
      const full = { ...next, ...(link.upstream ? { upstream: link.upstream } : {}) };
      this.open(workspace, full);
      await this.setLink(full);
      await this.fetchMedia(sync, full);
    });
  }
  branches(): Promise<string[]> { const l = this.needLink(); return this.api(l.host).listBranches(l.projectId).then((b) => b.map((x) => x.name).filter((n) => !n.startsWith('backup/'))); }
  mergeRequests(): Promise<MergeRequest[]> { const l = this.needLink(); return this.api(l.host).listMergeRequests(l.upstream?.projectId ?? l.projectId); }
  prepareMergeRequest(iid: number) { return this.run('Analyse de la Merge Request', () => { const l = this.needLink(); return this.syncService().prepareMergeRequest(l.upstream?.projectId ?? l.projectId, iid); }); }

  release(tag: string, description: string, stems: boolean): Promise<void | undefined> {
    return this.run('Création de la version', async () => {
      const files: { name: string; bytes: Uint8Array }[] = [];
      const p = this.state.ws.project;
      if (stems) {
        const used = new Set<string>();
        const tracks = cmd.sortedTracks(p).filter((x) => x.clips.length);
        for (const [i, t] of tracks.entries()) {
          this.set({ busy: `Rendu de ${t.name}` });
          const r = await renderMix(stemProject(p, t.id), (sha) => this.buffers.get(sha), { onProgress: (x) => this.set({ progress: (i + x) / tracks.length }) });
          let name = safeFileName(t.name);
          while (used.has(name)) name += '-2';
          used.add(name);
          files.push({ name: `${name}.wav`, bytes: encodeWav(r.channels, r.sampleRate, 'pcm24') });
        }
      }
      this.set({ progress: null, busy: 'Création de la version' });
      await this.syncService().release(this.needLink(), { tag, description, files });
      this.notify('info', `Version ${tag} créée.`);
    });
  }
  unlink(): Promise<void> { return this.setLink(null); }

  shareUrl(): string | null {
    const l = this.state.link;
    return l ? `${redirectUri()}#gitlab=${encodeURIComponent(`${l.host}|${l.path}|${l.branch}`)}` : null;
  }
  private readShareLink(): void {
    const code = /^#salon=([\w-]{12,20})$/.exec(location.hash)?.[1];
    if (code) {
      history.replaceState(null, '', location.pathname + location.search);
      // Rien ne part sur le réseau avant l'accord de la personne.
      try { this.set({ rejoin: { code: formatCode(code), via: 'relay', why: 'link' } }); } catch (e) { this.notify('error', message(e)); }
      return;
    }
    const raw = /^#gitlab=(.+)$/.exec(location.hash)?.[1];
    if (!raw) return;
    history.replaceState(null, '', location.pathname + location.search);
    try {
      const [host = '', path = '', branch = 'main'] = decodeURIComponent(raw).split('|');
      if (!/^[\w.-]+(\/[\w.-]+)+$/.test(path)) throw new Error('chemin');
      // Aucun appel réseau avant l'accord de l'utilisateur : le lien peut viser n'importe quel hôte.
      this.set({ shared: { host: normalizeHost(host), path, branch: cleanText(branch, 200) } });
    } catch { this.notify('error', 'Lien de partage invalide.'); }
  }
  async openShared(): Promise<void> {
    const s = this.state.shared;
    if (!s) return;
    this.set({ shared: null });
    try { const remote = await this.api(s.host).getProject(s.path); await this.openRemote(remote, s.branch, s.host); }
    catch (e) { this.notify('error', message(e)); }
  }

  /* --------------------------------------------------------- salon en direct */

  roomUrl(): string | null { return this.state.room?.via === 'relay' ? `${redirectUri()}#salon=${this.state.room.code}` : null; }
  createRoom(via: 'relay' | 'gitlab' = 'relay'): Promise<void> { return this.enterRoom('create', newRoomCode(), via); }
  joinRoom(code: string, via: 'relay' | 'gitlab' = 'relay'): Promise<void> { return this.enterRoom('join', code, via); }
  async acceptRejoin(): Promise<void> { const r = this.state.rejoin; if (r) await this.enterRoom(r.why === 'back' ? 'resume' : 'join', r.code, r.via); }
  dismissRejoin(): void { if (this.state.rejoin?.why === 'back') void rooms.close(this.state.ws.project.id); this.set({ rejoin: null }); }

  private async offerRejoin(id: Id): Promise<void> {
    const r = await rooms.get(id).catch(() => undefined);
    if (this.state.ws.project.id === id && !this.room && this.state.rejoin?.why !== 'link') this.set({ rejoin: r?.open ? { code: r.code, via: r.via, why: 'back' } : null });
  }

  private async enterRoom(mode: 'create' | 'join' | 'resume', raw: string, via: 'relay' | 'gitlab'): Promise<void> {
    let room: LiveRoom | null = null;
    try {
      if (this.state.preview) this.previewDraft(null);
      await this.leaveRoom();
      const code = formatCode(raw), { settings } = this.state;
      this.set({ home: false });
      const relays = parseRelays(settings.relays), ice = this.ice();
      this.set({ rejoin: null, notice: null, room: { code, via, phase: 'seeking', me: '', members: [], max: settings.roomPeople, maxMb: settings.roomMb } });
      // Avant l'arrivée des invités : ensuite, chacun n'ajoute que sa propre fiche.
      if (mode === 'create') { const ws = enroll(this.state.ws, this.self()); if (ws !== this.state.ws) this.commit(ws); }
      const secrets = await roomSecrets(code);
      const box = via === 'relay' ? new RelayMailbox(relays, secrets.topic) : (() => { const l = this.needLink(); return new GitLabMailbox(this.api(l.host), l.upstream?.projectId ?? l.projectId, secrets.topic); })();
      const mine = (): boolean => this.room === room;
      room = new LiveRoom(secrets, box, {
        assets: this.assetStore, partials: idbPartials,
        name: () => this.author(), person: () => this.state.settings.person, workspace: () => this.state.ws,
        show: (ws) => this.receive(ws),
        reconcile: (current, signal) => this.reconcile(current, signal),
        backup: (reason) => this.backup(reason),
        persist: (base) => this.keepBase(base, code, via),
        onChange: () => { if (mine()) this.roomChanged(room!, code, via); },
        onPresence: () => { if (mine()) this.presenceChanged(room!); },
        onProgress: (transfer) => { this.set({ transfer }); if (transfer) this.checkOpening(); },
        onAsset: (sha) => { if (this.state.ws.project.assets[sha] && this.state.assets[sha] !== 'ready') void this.loadAsset(sha); },
        onNotice: (kind, text) => {
          this.notify(kind, text);
          // Arrivées et départs s'effacent seuls : personne n'a à les fermer un par un.
          const { notice } = this.state;
          if (kind === 'info') setTimeout(() => { if (this.state.notice === notice) this.dismiss(); }, 5000);
        },
      }, {
        connect: () => new PeerLink(ice), maxMembers: settings.roomPeople, maxBytes: settings.roomMb * 1048576,
        // Le dépôt GitLab est relevé toutes les trois secondes : inutile d'écrire plus souvent.
        ...(via === 'gitlab' ? { pace: { seek: 12_000, takeover: 25_000, join: 60_000, here: 120_000 } } : {}),
      });
      this.room = room;
      this.roomChanged(room, code, via);
      this.presenceTimer = setInterval(() => this.showPresence(), 1000);
      await room.start(mode);
      // Demande au navigateur de garder les copies quand le disque manque de place.
      void navigator.storage?.persist?.();
    } catch (e) {
      if (this.room === room) this.closeRoom();
      if (!room || !this.left.has(room)) this.notify('error', message(e));
    }
  }
  private closeRoom(): void {
    clearInterval(this.presenceTimer);
    this.room = null;
    this.state.compare?.answer(null);
    this.others.set({ members: [], presence: new Map(), clips: new Map() });
    this.set({ room: null, transfer: null });
    this.checkOpening();
  }
  /** Départ volontaire : la copie est faite avant de fermer les connexions. */
  async leaveRoom(): Promise<void> {
    const { room } = this;
    if (!room) return;
    this.left.add(room);
    const id = this.state.ws.project.id;
    const leaving = room.leave();
    if (this.room === room) this.closeRoom();
    await leaving;
    await this.basing;
    await rooms.close(id).catch(() => undefined);
  }
  renameSelf(author: string): void { this.setSettings({ author }); this.room?.rename(); }

  private roomChanged(room: LiveRoom, code: string, via: 'relay' | 'gitlab'): void {
    if (room.phase === 'closed') {
      this.closeRoom();
      if (!this.left.has(room)) void this.offerRejoin(this.state.ws.project.id);
      return;
    }
    if (room.phase === 'lost' && this.state.room?.phase !== 'lost') this.lostAt = Date.now();
    this.set({ room: { code, via, phase: room.phase, me: room.me, members: room.members, max: room.maxMembers, maxMb: Math.round(room.maxBytes / 1048576) } });
    this.presenceChanged(room);
  }
  private keepBase(base: Workspace, code: string, via: 'relay' | 'gitlab'): void {
    // Le projet d'abord : une base plus récente que lui ferait passer le travail des autres pour effacé ici.
    this.basing = this.basing.then(() => this.save()).then(() => rooms.put({ projectId: base.project.id, code, via, open: true, base, at: Date.now() })).then(() => undefined, (e: unknown) => this.notify('error', message(e)));
  }

  /** Entrée ou retour dans un salon : choisit l'état de départ. Rien n'est perdu : la version locale est copiée avant tout remplacement. */
  private async reconcile(room: () => Workspace, signal: AbortSignal): Promise<Workspace | null> {
    const { id } = room().project;
    if (id !== this.state.ws.project.id) {
      await this.save();
      const local = await projects.load(id).catch(() => null), link = await db.get<RemoteLink>('links', id) ?? null;
      if (signal.aborted) return null;
      this.open(local ?? room(), link, true);
      if (!local) { this.notify('info', `Vous travaillez sur « ${room().project.name} ». Votre projet précédent reste dans Projets.`); return room(); }
    }
    await this.basing;
    const base = (await rooms.get(id).catch(() => undefined))?.base ?? null;
    if (signal.aborted) return null;
    // La boucle de lecture est personnelle : elle ne compte pas dans la comparaison.
    const alike = (a: Workspace, b: Workspace) => sameValue({ ...a, project: { ...a.project, loop: 0, assets: 0 } }, { ...b, project: { ...b.project, loop: 0, assets: 0 } });
    const mine = this.state.ws;
    if (alike(mine, room()) || (base && alike(mine, base))) return share(mine, room());
    await this.backup('Avant de rejoindre le salon');
    if (signal.aborted) return null;
    if (base && alike(base, room())) { this.notify('info', 'Vos changements faits hors connexion ont été envoyés au salon.'); return share(room(), { ...mine, project: { ...mine.project, assets: { ...room().project.assets, ...mine.project.assets } } }); }
    const rows = compareWorkspaces(base, mine, room());
    const merged = resolveWorkspaces(base, mine, room(), {});
    // La base peut dater de quelques secondes avant la coupure : si la réunion redonne le salon tel quel, il n'y a rien à demander.
    if (base && !merged.conflicts.length && alike(merged.workspace, room())) return share(mine, room());
    if (!rows.length || (base && !merged.conflicts.length && Date.now() - this.lostAt < BLIP_MS)) {
      if (rows.length) this.notify('info', 'Connexion rétablie. Les changements des deux côtés sont réunis.');
      return merged.workspace;
    }
    const choices = await new Promise<Record<string, Choice> | null>((resolve) => {
      const answer = (c: Record<string, Choice> | null) => { signal.removeEventListener('abort', cancel); this.set({ compare: null }); resolve(c); };
      const cancel = () => answer(null);
      signal.addEventListener('abort', cancel);
      this.stop();
      this.skipLoading();
      this.set({ compare: { rows, hasBase: !!base, answer } });
    });
    if (!choices) return null;
    // Le salon a pu avancer pendant la lecture : le calcul part de son état actuel.
    const { workspace, conflicts } = resolveWorkspaces(base, mine, room(), choices);
    this.set({ conflicts });
    this.notify('info', `Versions raccordées.${conflicts.length ? ' Les prises différentes sont côte à côte, sur des pistes parallèles muettes.' : ''}`);
    return workspace;
  }

  /** Endroit du pointeur, donné par l'arrangement ou le piano roll. */
  pointAt(place: Place | null): void {
    if (!this.room) return;
    this.place = place;
    this.showPresence();
  }
  private did(what: Doing, on: Id | null): void { this.doing = { what, on, at: Date.now() }; if (this.room) this.showPresence(); }
  private showPresence(): void {
    if (!this.room?.active) return;
    const s = this.state;
    const recent = this.held || Date.now() - this.doing.at < 2500;
    const doing: Doing = document.hidden ? 'away' : s.recording ? 'record' : recent ? this.doing.what : s.playing ? 'listen' : 'idle';
    const next: Presence = { at: document.hidden ? null : this.place, clips: [...s.clips].slice(0, 50), doing, on: doing === 'record' ? s.track : recent ? this.doing.on : null };
    if (sameValue(next, this.shown)) return;
    this.shown = next;
    this.room.point(next);
  }
  private presenceChanged(room: LiveRoom): void {
    const members = room.members.filter((m) => m.id !== room.me);
    const presence = new Map(members.flatMap((m) => { const p = room.presence.get(m.id); return p ? [[m.id, p] as const] : []; }));
    const clips = new Map(members.flatMap((m) => (presence.get(m.id)?.clips ?? []).map((c) => [c, m.color] as const)));
    const old = this.others.get().clips;
    const same = old.size === clips.size && [...clips].every(([k, v]) => old.get(k) === v);
    this.others.set({ members, presence, clips: same ? old : clips });
  }

  /* ------------------------------------------------------------------ P2P */

  private ice(): RTCIceServer[] { return parseIceServers(this.state.settings.iceJson); }

  private async addPeer(wire: Wire, link: PeerLink): Promise<void> {
    const id = newId('peer');
    const update = (p: Partial<Peer>) => this.set({ peers: this.state.peers.map((x) => (x.id === id ? { ...x, ...p } : x)) });
    const session = new PeerSession(wire, {
      name: this.author(), assets: this.assetStore, partials: idbPartials,
      workspace: () => this.normalized(),
      snapshotHashes: () => snapshots.hashes(this.state.ws.project.id),
      snapshot: (h) => snapshots.get(h),
      saveSnapshot: (ws) => snapshots.save(ws),
      onReady: ({ name, sameProject }) => update({ name, sameProject, ready: true }),
      onDraft: (d) => { this.set({ drafts: [...this.state.drafts.filter((x) => x.peer !== id), { ...d, peer: id }] }); this.retryMissing(); },
      onAnnotation: (a) => {
        const known = this.state.ws.annotations[a.id];
        if (!this.state.preview && (!known || a.updatedAt > known.updatedAt)) this.annotate((all) => ({ ...all, [a.id]: a }));
      },
      onProgress: (transfer) => this.set({ transfer }),
      onAck: () => this.notify('info', `${session.peerName} a fusionné votre brouillon.`),
      onError: (text) => this.notify('error', text),
      onClose: () => { this.sessions.delete(id); this.set({ peers: this.state.peers.filter((p) => p.id !== id), transfer: null }); },
    });
    this.sessions.set(id, session);
    this.set({ peers: [...this.state.peers, { id, name: 'Connexion', safety: await link.safetyNumber(), sameProject: true, ready: false }] });
    await session.start();
  }

  /** Échange manuel : invitation, réponse, validation. */
  async invite(): Promise<string | undefined> {
    return this.run('Préparation du code', async () => {
      this.pendingLink?.cancel();
      const link = (this.pendingLink = new PeerLink(this.ice()));
      this.watch(link);
      return encodeDescription(await link.offer());
    });
  }
  async answerInvite(code: string): Promise<string | undefined> {
    return this.run('Préparation de la réponse', async () => {
      this.pendingLink?.cancel();
      const link = (this.pendingLink = new PeerLink(this.ice()));
      const answer = encodeDescription(await link.answer(decodeDescription(code)));
      this.watch(link);
      return answer;
    });
  }
  async acceptAnswer(code: string): Promise<void> {
    await this.run('Connexion', async () => { if (!this.pendingLink) throw new Error('Créez d\'abord une invitation.'); await this.pendingLink.accept(decodeDescription(code)); });
  }
  private watch(link: PeerLink): void {
    link.opened.then(
      (wire) => { if (this.pendingLink === link) this.pendingLink = null; return this.addPeer(wire, link); },
      (e: Error) => { if (this.pendingLink === link) { this.pendingLink = null; this.notify('error', e.message); } },
    );
  }

  sendDraft(peerId: string, label: string): Promise<void | undefined> {
    return this.run('Envoi du brouillon', async () => {
      const s = this.sessions.get(peerId);
      if (!s) throw new Error('Ce pair est déconnecté.');
      const r = await s.sendDraft(label);
      this.notify('info', `Brouillon proposé à ${s.peerName} (${r.delta ? 'delta' : 'état complet'}, ${formatBytes(r.bytes)} hors médias).`);
    });
  }
  disconnect(peerId: string): void { this.sessions.get(peerId)?.close(); }

  previewDraft(draft: IncomingDraft | null): void {
    this.stop();
    this.set({ preview: draft, clips: new Set(), openClip: null });
    this.projectChanged();
  }
  discardDraft(draft: IncomingDraft): void {
    if (this.state.preview === draft) this.previewDraft(null);
    this.set({ drafts: this.state.drafts.filter((d) => d !== draft) });
  }
  async mergeDraft(draft: IncomingDraft & { peer: string }): Promise<void> {
    await this.run('Fusion du brouillon', async () => {
      if (this.state.preview) this.previewDraft(null);
      const other = draft.workspace.project.id !== this.state.ws.project.id;
      if (other) {
        await this.save();
        this.open(draft.workspace, null);
      } else {
        const { workspace, conflicts } = mergeWorkspaces(draft.base, this.normalized(), draft.workspace);
        this.replaceWorkspace(workspace);
        this.set({ conflicts });
      }
      this.set({ drafts: this.state.drafts.filter((d) => d !== draft) });
      await this.sessions.get(draft.peer)?.acknowledge(draft);
      this.notify('info', other ? `Projet de ${draft.from} ouvert sur cet appareil.` : `Brouillon de ${draft.from} fusionné.`);
    });
  }
}

const formatCode = (code: string): string => cleanRoomCode(code).replace(/(.{4})(?=.)/g, '$1-');

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} o`;
  return n < 1048576 ? `${(n / 1024).toFixed(1).replace('.', ',')} Ko` : `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`;
}

function download(bytes: Uint8Array, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const studio = new Studio();
