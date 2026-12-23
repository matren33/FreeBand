import type { Effect } from '../model/schema';
import { dbToGain, seededRandom } from './util';

/** Lien entre un paramètre du projet et un AudioParam. */
export interface ParamTarget {
  param: AudioParam;
  map: (v: number) => number;
  /** `map` n'est pas affine : les rampes doivent être subdivisées. */
  curved?: boolean;
}

export interface EffectNode {
  id: string;
  input: AudioNode;
  output: AudioNode;
  targets: Record<string, ParamTarget[]>;
  /** Paramètres sans AudioParam (courbe, réponse impulsionnelle…). */
  special?: (params: Record<string, number>) => void;
  filters: BiquadFilterNode[];
  dispose(): void;
}

const same = (v: number): number => v;
const target = (param: AudioParam, map = same, curved = false): ParamTarget => ({ param, map, curved });

const irCache = new WeakMap<BaseAudioContext, Map<number, AudioBuffer>>();

function impulse(ctx: BaseAudioContext, decay: number): AudioBuffer {
  const key = Math.round(decay * 20) / 20;
  let cache = irCache.get(ctx);
  if (!cache) irCache.set(ctx, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const length = Math.max(1, Math.round(ctx.sampleRate * key));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const random = seededRandom(0x5eed + c);
    const data = buffer.getChannelData(c);
    // -60 dB à la fin de la durée demandée.
    const k = Math.log(1000) / length;
    for (let i = 0; i < length; i++) data[i] = (random() * 2 - 1) * Math.exp(-k * i);
  }
  if (cache.size > 12) cache.clear();
  cache.set(key, buffer);
  return buffer;
}

const SHAPER_RANGE = 4;
const SHAPER_CURVE = Float32Array.from({ length: 4097 }, (_, i) => Math.tanh(((i / 4096) * 2 - 1) * SHAPER_RANGE));

/** Mélange sec/traité commun à la réverbération, au délai et à la saturation. */
function dryWet(ctx: BaseAudioContext): { input: GainNode; output: GainNode; dry: GainNode; wet: GainNode; mix: ParamTarget[] } {
  const input = ctx.createGain(), output = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain();
  input.connect(dry).connect(output);
  wet.connect(output);
  return { input, output, dry, wet, mix: [target(dry.gain, (v) => 1 - v), target(wet.gain)] };
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, q = Math.SQRT1_2): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = frequency; f.Q.value = q;
  return f;
}

type Shape = 'hard' | 'fuzz' | 'fold';
const curves = new Map<Shape, Float32Array<ArrayBuffer>>([
  ['hard', (x: number) => Math.max(-1, Math.min(1, x))],
  // Dissymétrique : ajoute des harmoniques paires. La composante continue est filtrée ensuite.
  ['fuzz', (x: number) => (x >= 0 ? Math.tanh(x * 3) : Math.tanh(x * 1.2) * 0.7)],
  ['fold', (x: number) => Math.sin(x * Math.PI * 0.5)],
].map(([name, f]) => [name as Shape, Float32Array.from({ length: 4097 }, (_, i) => (f as (x: number) => number)(((i / 4096) * 2 - 1) * SHAPER_RANGE))]));

/** Réponses des espaces : [durée en secondes, forme de l'enveloppe]. */
const SPACES: readonly [number, (t: number) => number][] = [
  [0.45, (t) => Math.exp(-6.9 * t)], [1.8, (t) => Math.exp(-6.9 * t)], [5.5, (t) => Math.min(1, t * 30) * Math.exp(-6.9 * t)],
  [1.2, (t) => t ** 3], [0.4, (t) => (t < 0.92 ? 1 - t * 0.35 : 0)],
];
const spaceCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
function spaceImpulse(ctx: BaseAudioContext, type: number, size: number): AudioBuffer {
  const step = Math.round(size * 20) / 20, key = `${type}:${step}`;
  let cache = spaceCache.get(ctx);
  if (!cache) spaceCache.set(ctx, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const [seconds, shape] = SPACES[type] ?? SPACES[0]!;
  const length = Math.max(1, Math.round(ctx.sampleRate * seconds * step));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const random = seededRandom(0xace + type * 8 + c), data = buffer.getChannelData(c);
    // Une pièce a peu d'échos au début : le bruit y est clairsemé. Une plaque est dense tout de suite.
    for (let i = 0; i < length; i++) { const t = i / length, x = random() * 2 - 1; data[i] = type === 0 && i < length * 0.3 && random() > 0.04 + t * 2 ? 0 : x * shape(t); }
  }
  if (cache.size > 12) cache.clear();
  cache.set(key, buffer);
  return buffer;
}

/** Fabrique qui retient chaque nœud créé, pour tout débrancher et arrêter d'un coup. */
class Kit {
  readonly nodes: AudioNode[] = [];
  private readonly oscillators: OscillatorNode[] = [];
  private readonly processors: AudioWorkletNode[] = [];
  constructor(readonly ctx: BaseAudioContext) {}
  add<T extends AudioNode>(n: T): T { this.nodes.push(n); return n; }
  gain(v = 1): GainNode { const g = this.add(this.ctx.createGain()); g.gain.value = v; return g; }
  delay(max: number, time = 0): DelayNode { const d = this.add(this.ctx.createDelay(max)); d.delayTime.value = time; return d; }
  filter(type: BiquadFilterType, frequency: number, q?: number): BiquadFilterNode { return this.add(filter(this.ctx, type, frequency, q)); }
  pan(v = 0): StereoPannerNode { const s = this.add(this.ctx.createStereoPanner()); s.pan.value = v; return s; }
  shaper(curve: Float32Array<ArrayBuffer>): WaveShaperNode { const s = this.add(this.ctx.createWaveShaper()); s.curve = curve; s.oversample = '4x'; return s; }
  compressor(): DynamicsCompressorNode { return this.add(this.ctx.createDynamicsCompressor()); }
  worklet(name: string): AudioWorkletNode {
    const n = this.add(new AudioWorkletNode(this.ctx, `freeband-${name}`, { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' }));
    if (name !== 'limiter') this.processors.push(n);
    return n;
  }
  /** Oscillateur lent. Son amplitude se règle par le gain rendu avec lui. */
  lfo(to: AudioParam, sign = 1): { osc: OscillatorNode; amount: GainNode } {
    const osc = this.add(this.ctx.createOscillator()), amount = this.gain(0);
    if (sign === 1) osc.connect(amount).connect(to); else osc.connect(amount).connect(this.gain(sign)).connect(to);
    osc.start();
    this.oscillators.push(osc);
    return { osc, amount };
  }
  mix(): ReturnType<typeof dryWet> { const m = dryWet(this.ctx); this.nodes.push(m.input, m.output, m.dry, m.wet); return m; }
  stop(): void { this.oscillators.forEach((o) => o.stop()); this.processors.forEach((n) => n.port.postMessage('stop')); }
}

type Built = Omit<EffectNode, 'id' | 'dispose' | 'filters'> & { nodes: AudioNode[]; stop?: () => void };
const LR_Q = -3.0103;

function buildMore(ctx: BaseAudioContext, type: Exclude<Effect['type'], 'eq' | 'compressor' | 'reverb' | 'delay' | 'saturation'>): Built {
  const k = new Kit(ctx);
  const done = (input: AudioNode, output: AudioNode, targets: EffectNode['targets'], special?: EffectNode['special']): Built =>
    ({ input, output, targets, nodes: k.nodes, stop: () => k.stop(), ...(special ? { special } : {}) });
  const db = (g: GainNode): ParamTarget[] => [target(g.gain, dbToGain, true)];
  const knobs = (n: AudioWorkletNode, ...names: string[]): EffectNode['targets'] => Object.fromEntries(names.map((name) => [name, [target(n.parameters.get(name)!)]]));

  switch (type) {
    case 'eq3': {
      const low = k.filter('lowshelf', 220), mid = k.filter('peaking', 1000, 0.8), high = k.filter('highshelf', 4500);
      low.connect(mid).connect(high);
      return done(low, high, { low: [target(low.gain)], mid: [target(mid.gain)], high: [target(high.gain)], midFreq: [target(mid.frequency)] });
    }
    case 'graphicEq': {
      const bands = [100, 200, 400, 800, 1600, 3200, 6400].map((f) => k.filter('peaking', f, 1.4)), level = k.gain();
      [...bands, level].reduce<AudioNode | null>((a, b) => { a?.connect(b); return b; }, null);
      return done(bands[0]!, level, { ...Object.fromEntries(bands.map((b, i) => [`band${'ABCDEFG'[i]}`, [target(b.gain)]])), level: db(level) });
    }
    case 'filter': {
      const f = k.filter('lowpass', 1200);
      return done(f, f, { freq: [target(f.frequency)], resonance: [target(f.Q)] }, ({ type: t = 0 }) => { f.type = (['lowpass', 'highpass', 'bandpass', 'notch'] as const)[t] ?? 'lowpass'; });
    }
    case 'autoFilter': {
      const m = k.mix(), f = k.filter('lowpass', 700), l = k.lfo(f.detune);
      m.input.connect(f).connect(m.wet);
      return done(m.input, m.output, { rate: [target(l.osc.frequency)], depth: [target(l.amount.gain, (v) => v * 2800)], freq: [target(f.frequency)], resonance: [target(f.Q)], mix: m.mix });
    }
    case 'exciter': {
      const input = k.gain(), output = k.gain(), cut = k.filter('highpass', 3500), drive = k.gain(), shaper = k.shaper(SHAPER_CURVE), clean = k.filter('highpass', 3500), amount = k.gain(0);
      input.connect(output);
      input.connect(cut).connect(drive).connect(shaper).connect(clean).connect(amount).connect(output);
      return done(input, output, { freq: [target(cut.frequency), target(clean.frequency)], drive: [target(drive.gain, (v) => dbToGain(v) / SHAPER_RANGE, true)], amount: [target(amount.gain)] });
    }
    case 'opto': {
      const comp = k.compressor(), gain = k.gain();
      comp.connect(gain);
      comp.attack.value = 0.01; comp.release.value = 0.35; comp.knee.value = 20;
      return done(comp, gain, { squeeze: [target(comp.threshold, (v) => -45 * v)], gain: db(gain) }, ({ mode = 0 }) => { comp.ratio.value = mode ? 14 : 3; });
    }
    case 'multiband': {
      const input = k.gain(), output = k.gain(), targets: EffectNode['targets'] = { output: db(output) };
      const pair = (t: BiquadFilterType, f: number, from: AudioNode): [BiquadFilterNode, BiquadFilterNode] => { const a = k.filter(t, f, LR_Q), b = k.filter(t, f, LR_Q); from.connect(a).connect(b); return [a, b]; };
      const lows = pair('lowpass', 200, input), rest = pair('highpass', 200, input), mids = pair('lowpass', 3000, rest[1]), highs = pair('highpass', 3000, rest[1]);
      // Même rotation de phase que les deux autres bandes : au repos, la somme reste plate.
      const align = k.filter('allpass', 3000, Math.SQRT1_2);
      lows[1].connect(align);
      const squeeze = (from: AudioNode, name: string) => { const c = k.compressor(); c.ratio.value = 4; c.knee.value = 6; c.attack.value = 0.008; c.release.value = 0.18; from.connect(c).connect(output); targets[name] = [target(c.threshold, (v) => -40 * v)]; };
      squeeze(align, 'low'); squeeze(mids[1], 'mid'); squeeze(highs[1], 'high');
      targets.lowFreq = [...lows, ...rest].map((f) => target(f.frequency));
      targets.highFreq = [...mids, ...highs, align].map((f) => target(f.frequency));
      return done(input, output, targets);
    }
    case 'maximizer': {
      const gain = k.gain(), limit = k.worklet('limiter');
      gain.connect(limit);
      return done(gain, limit, { gain: db(gain), ceiling: [target(limit.parameters.get('ceiling')!, dbToGain, true)] });
    }
    case 'gate': { const n = k.worklet('gate'); return done(n, n, knobs(n, 'threshold', 'range', 'attack', 'hold', 'release')); }
    case 'deesser': { const n = k.worklet('deesser'); return done(n, n, knobs(n, 'frequency', 'threshold', 'range')); }
    case 'transient': { const n = k.worklet('transient'), out = k.gain(); n.connect(out); return done(n, out, { ...knobs(n, 'attack', 'sustain'), output: db(out) }); }
    case 'autoTune': { const m = k.mix(), n = k.worklet('tune'); m.input.connect(n).connect(m.wet); return done(m.input, m.output, { ...knobs(n, 'key', 'scale', 'amount', 'speed'), mix: m.mix }); }
    case 'pitch': { const m = k.mix(), n = k.worklet('pitch'); m.input.connect(n).connect(m.wet); return done(m.input, m.output, { ...knobs(n, 'semitones', 'cents'), mix: m.mix }); }
    case 'bitcrusher': { const m = k.mix(), n = k.worklet('crush'); m.input.connect(n).connect(m.wet); return done(m.input, m.output, { ...knobs(n, 'bits', 'rate'), mix: m.mix }); }
    case 'octaver': {
      const input = k.gain(), output = k.gain(), dry = k.gain(), targets: EffectNode['targets'] = { dry: [target(dry.gain)] };
      input.connect(dry).connect(output);
      for (const [name, by] of [['low', -12], ['high', 12]] as const) { const n = k.worklet('pitch'), g = k.gain(0); n.parameters.get('semitones')!.value = by; input.connect(n).connect(g).connect(output); targets[name] = [target(g.gain)]; }
      return done(input, output, targets);
    }
    case 'doubler': {
      const m = k.mix(), targets: EffectNode['targets'] = { mix: m.mix, detune: [], time: [], width: [] };
      for (const side of [-1, 1]) {
        const n = k.worklet('pitch'), late = k.delay(0.1), place = k.pan();
        m.input.connect(n).connect(late).connect(place).connect(m.wet);
        targets.detune!.push(target(n.parameters.get('cents')!, (v) => v * side));
        targets.time!.push(target(late.delayTime, (v) => (side < 0 ? v : v * 1.6)));
        targets.width!.push(target(place.pan, (v) => v * side));
      }
      return done(m.input, m.output, targets);
    }
    case 'distortion': {
      const m = k.mix(), drive = k.gain(), shaper = k.shaper(curves.get('hard')!), dc = k.filter('highpass', 15), tone = k.filter('lowpass', 6000), out = k.gain();
      m.input.connect(drive).connect(shaper).connect(dc).connect(tone).connect(out).connect(m.wet);
      let now = 0;
      return done(m.input, m.output, { drive: [target(drive.gain, (v) => dbToGain(v) / SHAPER_RANGE, true)], tone: [target(tone.frequency)], output: db(out), mix: m.mix },
        ({ type: t = 0 }) => { if (t !== now) shaper.curve = curves.get((['hard', 'fuzz', 'fold'] as const)[t] ?? 'hard')!; now = t; });
    }
    case 'amp': {
      const cut = k.filter('highpass', 80), drive = k.gain(), shaper = k.shaper(SHAPER_CURVE), bass = k.filter('lowshelf', 160), mid = k.filter('peaking', 700, 0.8), treble = k.filter('highshelf', 2600), out = k.gain();
      // Haut-parleur de guitare : rien sous 90 Hz, une bosse de présence, presque rien au-dessus de 5 kHz.
      const cab = [k.filter('highpass', 90), k.filter('peaking', 2600, 1), k.filter('lowpass', 4800), k.filter('lowpass', 5200)] as const;
      cut.connect(drive).connect(shaper).connect(bass).connect(mid).connect(treble);
      cab[0].connect(cab[1]).connect(cab[2]).connect(cab[3]).connect(out);
      cab[1].gain.value = 4;
      let now = -1;
      return done(cut, out, { drive: [target(drive.gain, (v) => dbToGain(v) / SHAPER_RANGE, true)], bass: [target(bass.gain)], mid: [target(mid.gain)], treble: [target(treble.gain)], output: db(out) },
        ({ cab: on = 1 }) => { if (on !== now) { treble.disconnect(); treble.connect(on ? cab[0] : out); } now = on; });
    }
    case 'ringMod': {
      const m = k.mix(), ring = k.gain(0), l = k.lfo(ring.gain);
      l.amount.gain.value = 1;
      m.input.connect(ring).connect(m.wet);
      return done(m.input, m.output, { freq: [target(l.osc.frequency)], mix: m.mix });
    }
    case 'chorus': {
      const m = k.mix(), targets: EffectNode['targets'] = { mix: m.mix, rate: [], depth: [], width: [] };
      for (const side of [-1, 1]) {
        const line = k.delay(0.06, side < 0 ? 0.016 : 0.021), place = k.pan(), l = k.lfo(line.delayTime, side);
        m.input.connect(line).connect(place).connect(m.wet);
        targets.rate!.push(target(l.osc.frequency)); targets.depth!.push(target(l.amount.gain, (v) => v * 0.007)); targets.width!.push(target(place.pan, (v) => v * side));
      }
      return done(m.input, m.output, targets);
    }
    case 'flanger': {
      // Une boucle de Web Audio dure au moins 128 échantillons : le balayage reste au-dessus.
      const m = k.mix(), line = k.delay(0.03, 0.0058), back = k.gain(), l = k.lfo(line.delayTime);
      m.input.connect(line).connect(m.wet);
      line.connect(back).connect(line);
      return done(m.input, m.output, { rate: [target(l.osc.frequency)], depth: [target(l.amount.gain, (v) => v * 0.0028)], feedback: [target(back.gain)], mix: m.mix });
    }
    case 'phaser': {
      const m = k.mix(), stages = Array.from({ length: 6 }, () => k.filter('allpass', 800, 0.6)), l = k.lfo(stages[0]!.detune);
      stages.slice(1).forEach((s) => l.amount.connect(s.detune));
      [m.input, ...stages, m.wet].reduce<AudioNode | null>((a, b) => { a?.connect(b); return b; }, null);
      return done(m.input, m.output, { rate: [target(l.osc.frequency)], depth: [target(l.amount.gain, (v) => v * 2400)], freq: stages.map((s) => target(s.frequency)), mix: m.mix });
    }
    case 'tremolo': {
      const g = k.gain(), l = k.lfo(g.gain);
      return done(g, g, { rate: [target(l.osc.frequency)], depth: [target(g.gain, (v) => 1 - v / 2), target(l.amount.gain, (v) => v / 2)] },
        ({ shape = 0 }) => { const t = (['sine', 'triangle', 'square'] as const)[shape] ?? 'sine'; if (l.osc.type !== t) l.osc.type = t; });
    }
    case 'vibrato': {
      const line = k.delay(0.05, 0.008), l = k.lfo(line.delayTime);
      return done(line, line, { rate: [target(l.osc.frequency)], depth: [target(l.amount.gain, (v) => v * 0.006)] });
    }
    case 'rotary': {
      const m = k.mix(), targets: EffectNode['targets'] = { mix: m.mix, rate: [], depth: [] };
      // Le pavillon et le tambour ne tournent pas à la même vitesse.
      for (const [t, speed, bend] of [['highpass', 1, 0.0009], ['lowpass', 0.83, 0.0003]] as const) {
        const a = k.filter(t, 800, LR_Q), b = k.filter(t, 800, LR_Q), line = k.delay(0.02, 0.003), beat = k.gain(), place = k.pan();
        m.input.connect(a).connect(b).connect(line).connect(beat).connect(place).connect(m.wet);
        const l = k.lfo(line.delayTime), v = k.lfo(beat.gain), w = k.lfo(place.pan, -1);
        targets.rate!.push(...[l, v, w].map((x) => target(x.osc.frequency, (r) => r * speed)));
        targets.depth!.push(target(l.amount.gain, (d) => d * bend), target(v.amount.gain, (d) => d * 0.3), target(w.amount.gain, (d) => d * 0.7));
      }
      return done(m.input, m.output, targets);
    }
    case 'pingPong': {
      const m = k.mix(), mono = k.gain(), left = k.delay(2.05), right = k.delay(2.05), tone = k.filter('lowpass', 6000), go = k.gain(), back = k.gain(), join = k.add(ctx.createChannelMerger(2));
      mono.channelCount = 1; mono.channelCountMode = 'explicit';
      m.input.connect(mono).connect(left).connect(tone).connect(go).connect(right).connect(back).connect(left);
      tone.connect(join, 0, 0); right.connect(join, 0, 1);
      join.connect(m.wet);
      return done(m.input, m.output, { time: [target(left.delayTime), target(right.delayTime)], feedback: [target(go.gain), target(back.gain)], tone: [target(tone.frequency)], mix: m.mix });
    }
    case 'tapeEcho': {
      const m = k.mix(), line = k.delay(2.05), cut = k.filter('highpass', 140), tone = k.filter('lowpass', 2800), press = k.gain(1 / SHAPER_RANGE), tape = k.shaper(SHAPER_CURVE), back = k.gain(), l = k.lfo(line.delayTime);
      l.osc.frequency.value = 0.9;
      m.input.connect(line).connect(cut).connect(tone).connect(press).connect(tape).connect(m.wet);
      tape.connect(back).connect(line);
      return done(m.input, m.output, { time: [target(line.delayTime)], feedback: [target(back.gain)], wow: [target(l.amount.gain, (v) => v * 0.003)], tone: [target(tone.frequency)], mix: m.mix });
    }
    case 'space': {
      const m = k.mix(), conv = k.add(ctx.createConvolver()), tone = k.filter('lowpass', 8000);
      m.input.connect(conv).connect(tone).connect(m.wet);
      return done(m.input, m.output, { tone: [target(tone.frequency)], mix: m.mix }, ({ type: t = 0, size = 1 }) => { const ir = spaceImpulse(ctx, t, size); if (conv.buffer !== ir) conv.buffer = ir; });
    }
    case 'shimmer': {
      const m = k.mix(), up = k.worklet('pitch'), amount = k.gain(), first = k.add(ctx.createConvolver()), conv = k.add(ctx.createConvolver()), tone = k.filter('lowpass', 6000);
      up.parameters.get('semitones')!.value = 12;
      // L'octave part d'un son déjà réverbéré : les attaques y sont fondues.
      first.buffer = impulse(ctx, 0.8);
      m.input.connect(conv);
      m.input.connect(first).connect(up).connect(amount).connect(conv).connect(tone).connect(m.wet);
      return done(m.input, m.output, { amount: [target(amount.gain, (v) => v * 2)], tone: [target(tone.frequency)], mix: m.mix }, ({ decay = 4 }) => { const ir = impulse(ctx, decay); if (conv.buffer !== ir) conv.buffer = ir; });
    }
    case 'stereo': {
      const input = k.gain(), split = k.add(ctx.createChannelSplitter(2)), join = k.add(ctx.createChannelMerger(2)), mid = k.gain(0.5), side = k.gain(0.5), minus = k.gain(-1), cut = k.filter('highpass', 120), width = k.gain();
      const late = k.delay(0.05, 0.012), thin = k.filter('highpass', 250), spread = k.gain(0), flip = k.gain(-1);
      input.channelCount = 2; input.channelCountMode = 'explicit';
      input.connect(split);
      split.connect(mid, 0); split.connect(mid, 1); split.connect(side, 0); split.connect(minus, 1); minus.connect(side);
      side.connect(cut).connect(width);
      // Un retard ajouté d'un côté, retranché de l'autre : la somme mono ne change pas.
      mid.connect(late).connect(thin).connect(spread).connect(width);
      mid.connect(join, 0, 0); mid.connect(join, 0, 1); width.connect(join, 0, 0); width.connect(flip).connect(join, 0, 1);
      return done(input, join, { width: [target(width.gain)], spread: [target(spread.gain)], bassMono: [target(cut.frequency)] });
    }
    case 'autoPan': {
      const place = k.pan(), l = k.lfo(place.pan);
      return done(place, place, { rate: [target(l.osc.frequency)], depth: [target(l.amount.gain)] });
    }
    case 'utility': {
      const input = k.gain(), flip = k.gain(), out = k.gain();
      input.connect(flip).connect(out);
      input.channelCountMode = 'explicit';
      return done(input, out, { gain: db(out) }, ({ phase = 0, channels = 0 }) => { flip.gain.value = phase ? -1 : 1; input.channelCount = channels ? 1 : 2; });
    }
  }
}

function build(ctx: BaseAudioContext, fx: Effect): Built {
  switch (fx.type) {
    case 'eq': {
      const cut = filter(ctx, 'highpass', 20), low = filter(ctx, 'lowshelf', 120);
      const mid = filter(ctx, 'peaking', 1000), high = filter(ctx, 'highshelf', 6000);
      cut.connect(low).connect(mid).connect(high);
      return {
        input: cut, output: high, nodes: [cut, low, mid, high],
        targets: {
          lowCut: [target(cut.frequency)], lowGain: [target(low.gain)], midFreq: [target(mid.frequency)],
          midGain: [target(mid.gain)], midQ: [target(mid.Q)], highGain: [target(high.gain)],
        },
      };
    }
    case 'compressor': {
      const comp = ctx.createDynamicsCompressor(), gain = ctx.createGain();
      comp.connect(gain);
      return {
        input: comp, output: gain, nodes: [comp, gain],
        targets: {
          threshold: [target(comp.threshold)], ratio: [target(comp.ratio)], attack: [target(comp.attack)],
          release: [target(comp.release)], knee: [target(comp.knee)], makeup: [target(gain.gain, dbToGain, true)],
        },
      };
    }
    case 'reverb': {
      const m = dryWet(ctx);
      const pre = ctx.createDelay(0.25), conv = ctx.createConvolver(), tone = filter(ctx, 'lowpass', 7000);
      m.input.connect(pre).connect(conv).connect(tone).connect(m.wet);
      let current = -1;
      return {
        input: m.input, output: m.output, nodes: [m.input, m.dry, m.wet, m.output, pre, conv, tone],
        targets: { preDelay: [target(pre.delayTime)], tone: [target(tone.frequency)], mix: m.mix },
        special: ({ decay = 1.8 }) => {
          const ir = impulse(ctx, decay);
          if (decay !== current && conv.buffer !== ir) conv.buffer = ir;
          current = decay;
        },
      };
    }
    case 'delay': {
      const m = dryWet(ctx);
      const line = ctx.createDelay(2.05), tone = filter(ctx, 'lowpass', 5000), back = ctx.createGain();
      m.input.connect(line).connect(tone);
      tone.connect(back).connect(line);
      tone.connect(m.wet);
      return {
        input: m.input, output: m.output, nodes: [m.input, m.dry, m.wet, m.output, line, tone, back],
        targets: { time: [target(line.delayTime)], feedback: [target(back.gain)], tone: [target(tone.frequency)], mix: m.mix },
      };
    }
    case 'saturation': {
      const m = dryWet(ctx);
      const drive = ctx.createGain(), shaper = ctx.createWaveShaper(), tone = filter(ctx, 'lowpass', 12000), out = ctx.createGain();
      shaper.curve = SHAPER_CURVE;
      shaper.oversample = '4x';
      m.input.connect(drive).connect(shaper).connect(tone).connect(out).connect(m.wet);
      return {
        input: m.input, output: m.output, nodes: [m.input, m.dry, m.wet, m.output, drive, shaper, tone, out],
        targets: {
          drive: [target(drive.gain, (v) => dbToGain(v) / SHAPER_RANGE, true)], tone: [target(tone.frequency)],
          output: [target(out.gain, dbToGain, true)], mix: m.mix,
        },
      };
    }
    default: return buildMore(ctx, fx.type);
  }
}

export function createEffectNode(ctx: BaseAudioContext, fx: Effect): EffectNode {
  const { nodes, stop, ...core } = build(ctx, fx);
  const node: EffectNode = { ...core, id: fx.id, filters: nodes.filter((n) => n instanceof BiquadFilterNode), dispose: () => { stop?.(); nodes.forEach((n) => n.disconnect()); } };
  applyParams(node, fx.params, null, new Set());
  return node;
}

let sketch: OfflineAudioContext | null = null;
/** Gain en dB d'un effet fait de filtres en série, sur `points` fréquences de 20 Hz à 20 kHz. */
export function responseOf(fx: Effect, points: number): number[] {
  sketch ??= new OfflineAudioContext(1, 1, 48000);
  const node = createEffectNode(sketch, fx);
  const hz = Float32Array.from({ length: points }, (_, i) => 20 * 1000 ** (i / (points - 1))), mag = new Float32Array(points), phase = new Float32Array(points);
  const total = new Array<number>(points).fill(0);
  for (const f of node.filters) { f.getFrequencyResponse(hz, mag, phase); mag.forEach((m, i) => { total[i]! += 20 * Math.log10(m + 1e-6); }); }
  node.dispose();
  return total;
}

/** Écrit les valeurs statiques. `when = null` : immédiat (construction, rendu hors ligne). */
export function applyParams(node: EffectNode, params: Record<string, number>, when: number | null, automated: ReadonlySet<string>): void {
  for (const [name, targets] of Object.entries(node.targets)) {
    const v = params[name];
    if (v === undefined || automated.has(`fx:${node.id}:${name}`)) continue;
    for (const t of targets) writeParam(t, v, when);
  }
  node.special?.(params);
}

export function writeParam(t: ParamTarget, value: number, when: number | null): void {
  const nyquist = t.param.maxValue;
  const v = Math.min(nyquist, Math.max(t.param.minValue, t.map(value)));
  if (when === null) t.param.value = v;
  // Lissage de 15 ms : pas de bruit d'escalier quand on tourne un bouton.
  else t.param.setTargetAtTime(v, when, 0.015);
}
