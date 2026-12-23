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

function build(ctx: BaseAudioContext, fx: Effect): Omit<EffectNode, 'id' | 'dispose'> & { nodes: AudioNode[] } {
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
  }
}

export function createEffectNode(ctx: BaseAudioContext, fx: Effect): EffectNode {
  const { nodes, ...core } = build(ctx, fx);
  const node: EffectNode = { ...core, id: fx.id, dispose: () => nodes.forEach((n) => n.disconnect()) };
  applyParams(node, fx.params, null, new Set());
  return node;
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
