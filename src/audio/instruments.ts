import type { Instrument } from '../model/schema';
import { pluckSamples } from './pluck';
import { onVoiceEnd, retireVoice, seededRandom } from './util';

/** Une voix en cours. `release` suit l'enveloppe ; `kill` coupe en 5 ms (arrêt du transport). */
export interface Voice {
  release(at: number): void;
  kill(at: number): void;
}

const midiToHz = (pitch: number): number => 440 * 2 ** ((pitch - 69) / 12);
const velocityGain = (v: number): number => (v / 127) ** 1.6;

const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const random = seededRandom(0xd2);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}

/**
 * Enveloppe calculée de façon analytique : `cancelAndHoldAtTime` manque dans Firefox,
 * donc la valeur au relâchement est recalculée au lieu d'être lue.
 */
function envelope(param: AudioParam, when: number, peak: number, a: number, d: number, s: number, r: number) {
  const tc = d / 3;
  const valueAt = (t: number): number => {
    const x = t - when;
    if (x <= 0) return 0;
    return x < a ? (peak * x) / a : peak * (s + (1 - s) * Math.exp(-(x - a) / tc));
  };
  param.setValueAtTime(0, when);
  param.linearRampToValueAtTime(peak, when + a);
  param.setTargetAtTime(peak * s, when + a, tc);
  let end = Infinity;
  const drop = (at: number, constant: number, length: number): number => {
    const t = Math.max(at, when);
    if (t >= end) return end;
    // Après un premier relâchement, on repart de la courbe de relâchement et non de l'attaque.
    const v = released ? released.v * Math.exp(-(Math.max(0, t - released.t)) / released.tc) : valueAt(t);
    param.cancelScheduledValues(t);
    if (!released && t < when + a) param.linearRampToValueAtTime(v, t);
    else param.setValueAtTime(v, t);
    param.setTargetAtTime(0, t, constant);
    released = { t, v, tc: constant };
    end = t + length;
    return end;
  };
  let released: { t: number; v: number; tc: number } | null = null;
  return { release: (at: number) => drop(at, r / 4, r * 1.75), kill: (at: number) => drop(at, 0.0015, 0.012) };
}

function voice(ctx: BaseAudioContext, env: ReturnType<typeof envelope>, sources: AudioScheduledSourceNode[], nodes: AudioNode[]): Voice {
  const cleanup = () => nodes.forEach((n) => n.disconnect());
  onVoiceEnd(ctx, sources[0]!, cleanup);
  const stop = (t: number) => { sources.forEach((s) => s.stop(t)); retireVoice(ctx, t, cleanup); };
  return { release: (at) => stop(env.release(at)), kill: (at) => stop(env.kill(at)) };
}

const WAVES: OscillatorType[] = ['sawtooth', 'square', 'triangle', 'sine'];

function synth(ctx: BaseAudioContext, out: AudioNode, p: Record<string, number>, pitch: number, velocity: number, when: number): Voice {
  const amp = ctx.createGain(), lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(p.cutoff!, ctx.sampleRate / 2.2);
  lp.Q.value = p.resonance!;
  lp.detune.setValueAtTime(p.envAmount! * 1200, when);
  lp.detune.setTargetAtTime(0, when + p.attack!, p.decay! / 3);
  const oscs = [-1, 1].map((side) => {
    const o = ctx.createOscillator();
    o.type = WAVES[p.wave!] ?? 'sawtooth';
    o.frequency.value = midiToHz(pitch);
    o.detune.value = side * p.detune!;
    o.connect(lp);
    o.start(when);
    return o;
  });
  lp.connect(amp).connect(out);
  const env = envelope(amp.gain, when, 0.2 * velocityGain(velocity), p.attack!, p.decay!, p.sustain!, p.release!);
  return voice(ctx, env, oscs, [...oscs, lp, amp]);
}

function keys(ctx: BaseAudioContext, out: AudioNode, p: Record<string, number>, pitch: number, velocity: number, when: number): Voice {
  const hz = midiToHz(pitch);
  const carrier = ctx.createOscillator(), mod = ctx.createOscillator(), depth = ctx.createGain(), amp = ctx.createGain();
  carrier.frequency.value = hz;
  mod.frequency.value = Math.min(hz * p.ratio!, ctx.sampleRate / 2.2);
  const v = velocityGain(velocity);
  depth.gain.setValueAtTime(hz * p.brightness! * (0.3 + v), when);
  depth.gain.setTargetAtTime(hz * p.brightness! * 0.08, when, p.decay! / 4);
  mod.connect(depth).connect(carrier.frequency);
  carrier.connect(amp).connect(out);
  mod.start(when); carrier.start(when);
  return voice(ctx, envelope(amp.gain, when, 0.32 * v, 0.003, p.decay! * 1.5, 0, p.release!), [carrier, mod], [carrier, mod, depth, amp]);
}

const stringCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
function stringBuffer(ctx: BaseAudioContext, pitch: number, p: Record<string, number>): AudioBuffer {
  let cache = stringCache.get(ctx);
  if (!cache) stringCache.set(ctx, (cache = new Map()));
  const key = [pitch, p.tone, p.decay, p.position].join('|');
  let b = cache.get(key);
  if (!b) {
    const samples = pluckSamples(ctx.sampleRate, midiToHz(pitch), { tone: p.tone!, decay: p.decay!, position: p.position! });
    b = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    b.copyToChannel(samples, 0);
    if (cache.size >= 64) cache.clear();
    cache.set(key, b);
  }
  return b;
}

function pluck(ctx: BaseAudioContext, out: AudioNode, p: Record<string, number>, pitch: number, velocity: number, when: number): Voice {
  const source = ctx.createBufferSource(), touch = ctx.createBiquadFilter(), body = ctx.createBiquadFilter(), amp = ctx.createGain();
  source.buffer = stringBuffer(ctx, pitch, p);
  const v = velocityGain(velocity);
  // Une corde jouée doucement est aussi plus sourde.
  touch.type = 'lowpass'; touch.frequency.value = 1400 + 13000 * v; touch.Q.value = 0.5;
  body.type = 'peaking'; body.frequency.value = 190; body.Q.value = 0.9; body.gain.value = 9 * p.body!;
  source.connect(touch).connect(body).connect(amp).connect(out);
  source.start(when);
  return voice(ctx, envelope(amp.gain, when, 0.42 * v, 0.001, 1, 1, p.release!), [source], [source, touch, body, amp]);
}

/** Percussions : durée propre, le relâchement de la note n'a pas d'effet. */
function drums(ctx: BaseAudioContext, out: AudioNode, p: Record<string, number>, pitch: number, velocity: number, when: number): Voice {
  const v = velocityGain(velocity);
  const tune = 2 ** (p.tune! / 12);
  const mix = ctx.createGain();
  mix.connect(out);
  const nodes: AudioNode[] = [mix];
  const sources: AudioScheduledSourceNode[] = [];
  let length = 0;

  const env = (peak: number, seconds: number, at = when): GainNode => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak * v, at + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    g.connect(mix);
    nodes.push(g);
    length = Math.max(length, at - when + seconds);
    return g;
  };
  const tone = (from: number, to: number, sweep: number, peak: number, seconds: number, type: OscillatorType = 'sine') => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from * tune, when);
    o.frequency.exponentialRampToValueAtTime(to * tune, when + sweep);
    o.connect(env(peak, seconds * p.decay!));
    o.start(when);
    sources.push(o);
  };
  const hiss = (type: BiquadFilterType, hz: number, q: number, peak: number, seconds: number, at = when) => {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter();
    s.buffer = noise(ctx);
    s.loop = true;
    f.type = type; f.frequency.value = Math.min(hz * tune, ctx.sampleRate / 2.2); f.Q.value = q;
    s.connect(f).connect(env(peak, seconds * p.decay!, at));
    // Décalage dérivé de la hauteur : déterministe, et deux sons différents ne sont pas identiques.
    s.start(at, (pitch * 0.0137) % 1.5);
    nodes.push(f);
    sources.push(s);
  };
  const n = 0.35 + p.noise!;

  if (pitch <= 36) { tone(150, 46, 0.09, 0.95, 0.42); hiss('lowpass', 3000, 0.7, 0.12 * n, 0.015); }
  else if (pitch === 37) tone(1700, 1650, 0.02, 0.35, 0.04, 'square');
  else if (pitch === 38 || pitch === 40) { tone(210, 160, 0.06, 0.4, 0.14, 'triangle'); hiss('highpass', 1700, 0.7, 0.42 * n, 0.19); }
  else if (pitch === 39) for (const d of [0, 0.011, 0.023]) hiss('bandpass', 1300, 1.2, 0.5 * n, 0.12, when + d);
  else if (pitch === 42 || pitch === 44) hiss('highpass', 8200, 0.8, 0.26 * n, 0.05);
  else if (pitch === 46) hiss('highpass', 7600, 0.8, 0.26 * n, 0.34);
  else if (pitch === 49 || pitch === 57) hiss('highpass', 5200, 0.6, 0.3 * n, 1.3);
  else if (pitch === 51 || pitch === 59) { hiss('bandpass', 9000, 2.5, 0.22 * n, 0.7); tone(5400, 5350, 0.1, 0.03, 0.5, 'square'); }
  else { const hz = 70 + (pitch - 41) * 9; tone(Math.max(40, hz * 1.5), Math.max(30, hz), 0.08, 0.7, 0.3); }

  const end = when + length + 0.02;
  sources.forEach((s) => s.stop(end));
  retireVoice(ctx, end, () => nodes.forEach((x) => x.disconnect()));
  let left = sources.length;
  sources.forEach((s) => onVoiceEnd(ctx, s, () => { if (--left === 0) nodes.forEach((x) => x.disconnect()); }));
  return {
    release: () => undefined,
    kill: (at) => {
      if (at >= end) return;
      mix.gain.setTargetAtTime(0, Math.max(at, when), 0.0015);
      sources.forEach((s) => s.stop(Math.max(at, when) + 0.012));
    },
  };
}

export function startVoice(ctx: BaseAudioContext, out: AudioNode, instrument: Instrument, pitch: number, velocity: number, when: number): Voice {
  const play = { synth, keys, pluck, drums }[instrument.type];
  return play(ctx, out, instrument.params, pitch, velocity, when);
}
