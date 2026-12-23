import type { Id, Project, Sha256, Ticks } from '../model/schema';
import { ticksPerBar, ticksPerBeat, ticksToSeconds } from '../model/time';
import { limiterLatencyFrames, loadGraphWorklets, MixGraph } from './graph';
import { startVoice, type Voice } from './instruments';
import { Scheduler, tickAt, timeAt, type Segment } from './scheduler';
import { workletUrl } from './util';

/** Réveil du planificateur et avance de programmation. L'avance couvre un blocage de 150 ms du fil principal. */
const TICK_MS = 25;
const LOOKAHEAD = 0.2;
const START_DELAY = 0.06;

export interface PlayOptions {
  /** Mesures de décompte avant le départ. */
  countInBars?: number;
  /** Ignore la boucle : obligatoire pendant un enregistrement. */
  linear?: boolean;
}

/**
 * Transport et lecture en direct.
 * La seule horloge est `AudioContext.currentTime` ; le minuteur ne fait que réveiller le planificateur.
 */
export class AudioEngine {
  ctx: AudioContext | null = null;
  private graph: MixGraph | null = null;
  private scheduler: Scheduler | null = null;
  private clicks: GainNode | null = null;
  private ticker: Worker | null = null;
  private starting: Promise<AudioContext> | null = null;

  private project: Project | null = null;
  private readonly buffers = new Map<Sha256, AudioBuffer>();
  private segments: Segment[] = [];
  private startTick: Ticks = 0;
  private linear = false;
  private nextClick = 0;
  private readonly live = new Map<string, Voice>();
  private readonly meterData = new Float32Array(1024);

  playing = false;
  metronome = false;

  /** À appeler depuis un geste de l'utilisateur : les navigateurs bloquent le son sinon. */
  start(): Promise<AudioContext> {
    this.starting ??= (async () => {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      // Avant le chargement : la demande de reprise doit rester dans le geste.
      void ctx.resume();
      await loadGraphWorklets(ctx);
      await ctx.audioWorklet.addModule(workletUrl('recorder'));
      this.ctx = ctx;
      this.graph = new MixGraph(ctx, ctx.destination, true);
      this.scheduler = new Scheduler(ctx, this.graph, (sha) => this.buffers.get(sha));
      // Le métronome évite le bus master (et l'export) mais subit le même retard que lui.
      const align = ctx.createDelay(0.1);
      align.delayTime.value = limiterLatencyFrames(ctx.sampleRate) / ctx.sampleRate;
      this.clicks = ctx.createGain();
      this.clicks.gain.value = 0.35;
      this.clicks.connect(align).connect(ctx.destination);
      this.ticker = new Worker(workletUrl('ticker'));
      this.ticker.onmessage = () => this.pump();
      if (this.project) this.graph.sync(this.project);
      return ctx;
    })().catch((e: unknown) => { this.starting = null; throw e; });
    void this.ctx?.resume();
    return this.starting;
  }

  setBuffer(sha: Sha256, buffer: AudioBuffer): void {
    this.buffers.set(sha, buffer);
    if (!this.playing || !this.project) return;
    for (const t of this.project.tracks) if (t.clips.some((c) => c.kind === 'audio' && c.asset === sha)) this.restartTrack(t.id);
  }
  buffer(sha: Sha256): AudioBuffer | undefined { return this.buffers.get(sha); }
  /** Libère les médias décodés que le projet n'utilise plus. */
  keepBuffers(used: ReadonlySet<Sha256>): void {
    for (const sha of this.buffers.keys()) if (!used.has(sha)) this.buffers.delete(sha);
  }

  setProject(next: Project): void {
    const prev = this.project;
    this.project = next;
    if (!this.graph) return;
    this.graph.sync(next, this.playing ? this.automated(next) : undefined);
    if (!this.playing || !prev || prev === next) return;
    if (prev.tempo !== next.tempo || prev.loop !== next.loop || prev.id !== next.id) {
      // Le tick courant se lit avec l'ancien tempo, avant de repartir.
      this.relocate(this.position());
      return;
    }
    for (const t of next.tracks) {
      const old = prev.tracks.find((x) => x.id === t.id);
      if (old === t) continue;
      if (!old || old.clips !== t.clips || old.automation !== t.automation || old.effects !== t.effects || old.instrument?.type !== t.instrument?.type) this.restartTrack(t.id);
    }
    for (const old of prev.tracks) if (!next.tracks.some((t) => t.id === old.id)) this.scheduler!.kill(this.now() + 0.005, old.id);
  }

  async play(from: Ticks, options: PlayOptions = {}): Promise<number> {
    const ctx = await this.start();
    if (!this.project) throw new Error('Aucun projet chargé');
    if (this.playing) this.halt();
    const p = this.project;
    this.linear = options.linear ?? false;
    const preroll = ticksToSeconds((options.countInBars ?? 0) * ticksPerBar(p.tempo), p.tempo.bpm);
    const t0 = ctx.currentTime + START_DELAY;
    this.playing = true;
    this.graph!.sync(p, this.automated(p));
    this.begin(from, t0 + preroll);
    if (preroll > 0) {
      const beat = ticksPerBeat(p.tempo);
      const count = (options.countInBars ?? 0) * p.tempo.numerator;
      for (let i = 0; i < count; i++) this.click(t0 + ticksToSeconds(i * beat, p.tempo.bpm), i % p.tempo.numerator === 0);
    }
    this.pump();
    this.ticker!.postMessage(TICK_MS);
    return t0 + preroll;
  }

  stop(): void {
    if (!this.playing) return;
    this.startTick = this.position();
    this.halt();
    if (this.project) this.graph?.sync(this.project);
  }

  seek(tick: Ticks): void {
    if (this.playing) this.relocate(tick);
    else this.startTick = tick;
  }

  /** Position entendue maintenant : l'horloge audio moins la latence de sortie. */
  position(): Ticks {
    if (!this.playing || !this.ctx) return this.startTick;
    const heard = this.ctx.currentTime - this.outputLatency();
    let seg = this.segments[0];
    for (const s of this.segments) if (s.time <= heard) seg = s;
    if (!seg) return this.startTick;
    return Math.min(seg.endTick, Math.max(seg.tick, tickAt(seg, heard)));
  }

  outputLatency(): number {
    if (!this.ctx) return 0;
    // `outputLatency` manque dans certains navigateurs ; `baseLatency` est alors une borne basse.
    return this.ctx.outputLatency || this.ctx.baseLatency || 0;
  }
  /** Retard total entre un événement programmé et l'oreille. */
  monitoringLatency(): number {
    return this.ctx ? this.outputLatency() + limiterLatencyFrames(this.ctx.sampleRate) / this.ctx.sampleRate : 0;
  }

  /** Crête linéaire du dernier bloc. */
  level(id: Id | 'master'): number {
    const node = id === 'master' ? this.graph?.masterMeter : this.graph?.channels.get(id)?.meter;
    if (!node) return 0;
    node.getFloatTimeDomainData(this.meterData);
    let peak = 0;
    for (const x of this.meterData) { const a = Math.abs(x); if (a > peak) peak = a; }
    return peak;
  }

  trackInput(id: Id): AudioNode | undefined { return this.graph?.input(id); }

  /** Jeu en direct (clavier MIDI, piano roll). */
  noteOn(trackId: Id, pitch: number, velocity: number): void {
    const instrument = this.project?.tracks.find((t) => t.id === trackId)?.instrument;
    const out = this.graph?.input(trackId);
    if (!instrument || !out || !this.ctx) return;
    this.noteOff(trackId, pitch);
    this.live.set(`${trackId}:${pitch}`, startVoice(this.ctx, out, instrument, pitch, velocity, this.ctx.currentTime + 0.002));
  }
  noteOff(trackId: Id, pitch: number): void {
    const key = `${trackId}:${pitch}`;
    this.live.get(key)?.release(this.now() + 0.002);
    this.live.delete(key);
  }

  private now(): number { return this.ctx?.currentTime ?? 0; }

  private automated(p: Project): Map<Id, Set<string>> {
    return new Map(p.tracks.map((t) => [t.id, new Set(t.automation.filter((l) => l.enabled && l.points.length).map((l) => l.id))]));
  }

  private begin(tick: Ticks, time: number): void {
    const loop = this.project!.loop;
    const inLoop = !this.linear && loop.enabled && tick < loop.end;
    this.segments = [{ time, tick, endTick: inLoop ? loop.end : Infinity, bpm: this.project!.tempo.bpm, scheduledTo: tick }];
    const beat = ticksPerBeat(this.project!.tempo);
    this.nextClick = Math.ceil(tick / beat) * beat;
  }

  private halt(): void {
    this.playing = false;
    this.ticker?.postMessage(0);
    this.scheduler?.kill(this.now() + 0.003);
    if (this.project) this.scheduler?.cancelAutomation(this.project.tracks, this.now());
    this.segments = [];
  }

  private relocate(tick: Ticks): void {
    const at = this.now() + 0.02;
    this.scheduler!.kill(at);
    this.scheduler!.cancelAutomation(this.project!.tracks, at);
    this.begin(tick, at);
    this.pump();
  }

  private restartTrack(id: Id): void {
    const track = this.project?.tracks.find((t) => t.id === id);
    if (!track || !this.scheduler) return;
    const at = this.now() + 0.01;
    this.scheduler.kill(at, id);
    this.scheduler.cancelAutomation([track], at);
    this.segments.forEach((s, i) => {
      const next = this.segments[i + 1];
      if (next && next.time <= at) return;
      this.scheduler!.scheduleTrack(track, s, Math.max(s.tick, tickAt(s, at)), s.scheduledTo, true);
    });
  }

  /** Programme tout ce qui tombe dans la fenêtre d'avance. */
  private pump(): void {
    if (!this.playing || !this.ctx || !this.project) return;
    const now = this.ctx.currentTime;
    const horizon = now + LOOKAHEAD;
    for (;;) {
      const seg = this.segments.at(-1);
      if (!seg) return;
      const to = Math.min(seg.endTick, tickAt(seg, horizon));
      if (to > seg.scheduledTo) {
        this.scheduler!.schedule(this.project, seg, seg.scheduledTo, to, seg.scheduledTo === seg.tick);
        this.scheduleClicks(seg, to);
        seg.scheduledTo = to;
      }
      if (to < seg.endTick) break;
      const { start, end } = this.project.loop;
      const time = timeAt(seg, seg.endTick);
      this.segments.push({ time, tick: start, endTick: end, bpm: seg.bpm, scheduledTo: start });
      const beat = ticksPerBeat(this.project.tempo);
      this.nextClick = Math.ceil(start / beat) * beat;
    }
    while (this.segments.length > 1 && this.segments[1]!.time < now - 1) this.segments.shift();
    this.scheduler!.prune(now);
  }

  private scheduleClicks(seg: Segment, to: Ticks): void {
    const { tempo } = this.project!;
    const beat = ticksPerBeat(tempo), bar = ticksPerBar(tempo);
    for (; this.nextClick < to; this.nextClick += beat) {
      if (this.metronome) this.click(timeAt(seg, this.nextClick), this.nextClick % bar === 0);
    }
  }

  private click(at: number, accent: boolean): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(1, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.045);
    o.connect(g).connect(this.clicks!);
    o.start(at);
    o.stop(at + 0.05);
    o.onended = () => g.disconnect();
  }
}
