import { sortedEffects } from '../model/commands';
import { audibleTracks, outputOf } from '../model/routing';
import type { Effect, Id, Project, Track } from '../model/schema';
import { applyParams, createEffectNode, writeParam, type EffectNode, type ParamTarget } from './effects';
import { dbToGain, workletUrl } from './util';

/** Doit suivre la valeur par défaut de `LimiterCore`. */
const LIMITER_LOOKAHEAD = 0.005;
export const limiterLatencyFrames = (sampleRate: number): number => Math.max(2, Math.round(sampleRate * LIMITER_LOOKAHEAD)) - 1;

export const loadGraphWorklets = async (ctx: BaseAudioContext): Promise<void> => { await Promise.all(['limiter', 'effects'].map((name) => ctx.audioWorklet.addModule(workletUrl(name)))); };

interface Chain { signature: string; nodes: EffectNode[] }

export interface Channel {
  input: GainNode;
  chain: Chain;
  fader: GainNode;
  panner: StereoPannerNode;
  gate: GainNode;
  meter: AnalyserNode | null;
  output: string;
}

/**
 * Graphe de mixage, identique en direct et hors ligne :
 *
 *   sources -> entrée -> effets -> fader -> panoramique -> mute -> bus ou master
 *   master  -> effets -> fader -> limiteur -> sortie
 */
export class MixGraph {
  readonly channels = new Map<Id, Channel>();
  readonly masterInput: GainNode;
  private readonly masterFader: GainNode;
  private readonly limiter: AudioWorkletNode;
  private masterChain: Chain = { signature: '', nodes: [] };
  readonly masterMeter: AnalyserNode | null;
  private project: Project | null = null;

  constructor(readonly ctx: BaseAudioContext, destination: AudioNode, private readonly metering: boolean) {
    this.masterInput = this.stereo();
    this.masterFader = ctx.createGain();
    this.limiter = new AudioWorkletNode(ctx, 'freeband-limiter', { outputChannelCount: [2] });
    this.masterInput.connect(this.masterFader).connect(this.limiter).connect(destination);
    this.masterMeter = this.meter(this.limiter);
  }

  /** Aligne le graphe sur le projet. Ne reconstruit que ce qui a changé de structure. */
  sync(project: Project, automated: ReadonlyMap<Id, ReadonlySet<string>> = new Map()): void {
    const prev = this.project;
    this.project = project;
    // Première construction : valeurs immédiates. Ensuite : valeurs lissées.
    const when = prev ? this.ctx.currentTime : null;
    const ids = new Set(project.tracks.map((t) => t.id));
    for (const [id, ch] of this.channels) if (!ids.has(id)) { this.drop(ch); this.channels.delete(id); }

    for (const t of project.tracks) if (!this.channels.has(t.id)) this.channels.set(t.id, this.create());
    const audible = audibleTracks(project);
    for (const t of project.tracks) {
      const ch = this.channels.get(t.id)!;
      const fresh = ch.output === '';
      const at = fresh ? null : when;
      const lanes = automated.get(t.id) ?? new Set<string>();
      this.syncChain(ch.chain, t.effects, ch.input, ch.fader, at, lanes);
      if (!lanes.has('volume')) writeParam(volumeTarget(ch), t.volumeDb, at);
      if (!lanes.has('pan')) writeParam(panTarget(ch), t.pan, at);
      writeParam({ param: ch.gate.gain, map: (v) => v }, audible.has(t.id) ? 1 : 0, at);
      const out = outputOf(t, project.tracks);
      if (out !== ch.output) {
        ch.gate.disconnect();
        ch.gate.connect(out === 'master' ? this.masterInput : this.channels.get(out)!.input);
        if (ch.meter) ch.gate.connect(ch.meter);
        ch.output = out;
      }
    }

    this.syncChain(this.masterChain, project.master.effects, this.masterInput, this.masterFader, when, new Set());
    writeParam({ param: this.masterFader.gain, map: dbToGain }, project.master.volumeDb, when);
    this.limiter.parameters.get('ceiling')!.value = dbToGain(project.master.limiter.ceilingDb);
    this.limiter.parameters.get('enabled')!.value = project.master.limiter.enabled ? 1 : 0;
  }

  /** AudioParams visés par une cible d'automation. */
  targets(track: Track, laneId: string): ParamTarget[] {
    const ch = this.channels.get(track.id);
    if (!ch) return [];
    if (laneId === 'volume') return [volumeTarget(ch)];
    if (laneId === 'pan') return [panTarget(ch)];
    const [, fx, param] = laneId.split(':');
    return ch.chain.nodes.find((n) => n.id === fx)?.targets[param ?? ''] ?? [];
  }

  input(id: Id): AudioNode | undefined { return this.channels.get(id)?.input; }

  dispose(): void {
    for (const ch of this.channels.values()) this.drop(ch);
    this.masterChain.nodes.forEach((n) => n.dispose());
    this.masterInput.disconnect(); this.masterFader.disconnect(); this.limiter.disconnect();
  }

  private stereo(): GainNode {
    const g = this.ctx.createGain();
    // Toujours stéréo : sinon une prise mono perd 3 dB au centre par rapport à une prise stéréo.
    g.channelCount = 2; g.channelCountMode = 'explicit';
    return g;
  }

  private meter(source: AudioNode): AnalyserNode | null {
    if (!this.metering) return null;
    const a = this.ctx.createAnalyser();
    a.fftSize = 1024;
    source.connect(a);
    return a;
  }

  private create(): Channel {
    const input = this.stereo(), fader = this.ctx.createGain(), panner = this.ctx.createStereoPanner(), gate = this.ctx.createGain();
    input.connect(fader).connect(panner).connect(gate);
    return { input, fader, panner, gate, chain: { signature: '', nodes: [] }, meter: this.meter(gate), output: '' };
  }

  private drop(ch: Channel): void {
    ch.chain.nodes.forEach((n) => n.dispose());
    for (const n of [ch.input, ch.fader, ch.panner, ch.gate]) n.disconnect();
  }

  private syncChain(chain: Chain, effects: Effect[], from: AudioNode, to: AudioNode, when: number | null, automated: ReadonlySet<string>): void {
    const active = sortedEffects(effects).filter((e) => e.enabled);
    const signature = active.map((e) => `${e.id}:${e.type}`).join('|');
    if (signature !== chain.signature) {
      chain.nodes.forEach((n) => n.dispose());
      from.disconnect();
      chain.nodes = active.map((e) => createEffectNode(this.ctx, e));
      let tail = from;
      for (const n of chain.nodes) { tail.connect(n.input); tail = n.output; }
      tail.connect(to);
      chain.signature = signature;
    } else {
      active.forEach((e, i) => applyParams(chain.nodes[i]!, e.params, when, automated));
    }
  }
}

const volumeTarget = (ch: Channel): ParamTarget => ({ param: ch.fader.gain, map: dbToGain, curved: true });
const panTarget = (ch: Channel): ParamTarget => ({ param: ch.panner.pan, map: (v) => v });
