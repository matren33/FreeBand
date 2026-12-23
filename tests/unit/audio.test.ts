import { describe, expect, it } from 'vitest';
import { pluckSamples } from '../../src/audio/pluck';
import { SOUNDS, soundOf } from '../../src/model/sounds';
import { muxOggOpus, oggCrc, opusHead } from '../../src/audio/ogg';
import { fadeGain, notesInRange, tickAt, timeAt } from '../../src/audio/scheduler';
import { encodeWav } from '../../src/audio/wav';
import { LimiterCore } from '../../public/worklets/limiter.js';
import { CrushCore, DeEsserCore, GateCore, nearestNote, PitchCore, PitchDetector, TransientCore, TuneCore } from '../../public/worklets/effects.js';
import { audioClip, midiClip } from './helpers';

describe('WAV', () => {
  it('écrit un en-tête exact et des échantillons fidèles', () => {
    const x = Float32Array.of(0, 0.5, -1, 1);
    const wav = encodeWav([x, x], 44100, 'pcm24');
    const v = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe('RIFF');
    expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([2, 44100, 24, 24]);
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    const at = (i: number) => (wav[44 + i * 6]! | (wav[45 + i * 6]! << 8) | (wav[46 + i * 6]! << 16)) << 8 >> 8;
    expect([at(0), at(1), at(2), at(3)]).toEqual([0, 4194304, -8388607, 8388607]);
  });
  it('est déterministe, même avec du dither', () => {
    const x = Float32Array.from({ length: 999 }, (_, i) => Math.sin(i / 9) * 0.3);
    expect(encodeWav([x], 48000, 'pcm16')).toEqual(encodeWav([x], 48000, 'pcm16'));
  });
});

describe('effets calculés', () => {
  const RATE = 48000;
  const sine = (hz: number, seconds = 1, level = 0.5) => Float32Array.from({ length: RATE * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / RATE) * level);
  /** Par blocs de 128, comme dans le navigateur. */
  const run = (core: { process: (...a: never[]) => void }, x: Float32Array, p: Record<string, number>) => {
    const l = new Float32Array(x.length), r = new Float32Array(x.length);
    for (let i = 0; i + 128 <= x.length; i += 128) (core.process as (...a: unknown[]) => void)(x.subarray(i, i + 128), x.subarray(i, i + 128), l.subarray(i, i + 128), r.subarray(i, i + 128), 128, p);
    expect(l.every(Number.isFinite)).toBe(true);
    return l;
  };
  /** Fréquence par les passages à zéro, sur la seconde moitié. */
  const pitch = (x: Float32Array) => { const y = x.subarray(x.length / 2, x.length - 256); let n = 0, first = -1, last = 0; for (let i = 1; i < y.length; i++) if (y[i - 1]! < 0 && y[i]! >= 0) { if (first < 0) first = i; else n++; last = i; } return (n * RATE) / (last - first); };
  const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
  const peak = (x: Float32Array, from = 0) => x.subarray(from).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

  it('mesure la hauteur d\'une voix de 80 à 900 Hz', () => {
    for (const hz of [80, 147, 220, 440, 880]) {
      const d = new PitchDetector(RATE);
      for (const v of sine(hz, 0.3)) d.push(v);
      expect(Math.abs(cents(RATE / d.period, hz)), `${hz} Hz`).toBeLessThan(6);
    }
    const quiet = new PitchDetector(RATE);
    for (let i = 0; i < 9600; i++) quiet.push(0);
    expect(quiet.period).toBe(0);
  });
  it('transpose juste, sans creux de niveau', () => {
    for (const semitones of [-12, -5, 3, 7, 12]) {
      const y = run(new PitchCore(RATE), sine(220), { semitones, cents: 0 });
      expect(Math.abs(cents(pitch(y), 220 * 2 ** (semitones / 12))), `${semitones}`).toBeLessThan(8);
      for (let i = RATE / 2; i + 2400 < y.length; i += 1200) expect(peak(y.slice(i, i + 1200))).toBeGreaterThan(0.42);
      expect(peak(y)).toBeLessThan(0.56);
    }
  });
  it('corrige une note fausse vers la gamme', () => {
    expect([nearestNote(60.4, 0, 0), nearestNote(61.2, 0, 1), nearestNote(66, 9, 2)]).toEqual([60, 62, 65]);
    // La plus 40 centièmes : revient au la.
    const y = run(new TuneCore(RATE), sine(440 * 2 ** (0.4 / 12)), { key: 0, scale: 1, amount: 1, speed: 0.01 });
    expect(Math.abs(cents(pitch(y), 440))).toBeLessThan(8);
  });
  it('la porte laisse passer le fort et coupe le faible', () => {
    const p = { threshold: -30, range: -80, attack: 0.001, hold: 0.01, release: 0.02 };
    expect(peak(run(new GateCore(RATE), sine(300, 1, 0.5), p), RATE / 2)).toBeCloseTo(0.5, 2);
    expect(peak(run(new GateCore(RATE), sine(300, 1, 0.01), p), RATE / 2)).toBeLessThan(1e-4);
  });
  it('le dé-esseur baisse les aigus seulement', () => {
    const p = { frequency: 5000, threshold: -30, range: 12 };
    expect(peak(run(new DeEsserCore(RATE), sine(200), p), RATE / 2)).toBeGreaterThan(0.47);
    expect(peak(run(new DeEsserCore(RATE), sine(9000), p), RATE / 2)).toBeLessThan(0.3);
  });
  it('réduit la résolution au nombre de bits demandé', () => {
    expect(new Set(run(new CrushCore(RATE), sine(100), { bits: 2, rate: 48000 })).size).toBeLessThanOrEqual(5);
  });
  it('renforce l\'attaque sans toucher un son tenu', () => {
    const p = { attack: 12, sustain: 0 }, y = run(new TransientCore(RATE), sine(1000), p);
    expect(peak(y.slice(0, 1500))).toBeGreaterThan(0.8);
    expect(peak(y, RATE / 2)).toBeLessThan(0.56);
  });
});

describe('Ogg', () => {
  it('calcule le CRC attendu et chaîne les pages', () => {
    const packets = Array.from({ length: 120 }, (_, i) => ({ data: new Uint8Array(i === 7 ? 510 : 200).fill(i), samples: 960 }));
    const file = muxOggOpus(opusHead(2, 312, 48000), packets, 114000);
    let at = 0, last = -1, pages = 0;
    while (at < file.length) {
      expect(new TextDecoder().decode(file.subarray(at, at + 4))).toBe('OggS');
      const v = new DataView(file.buffer, at);
      const n = file[at + 26]!;
      const body = file.subarray(at + 27, at + 27 + n).reduce((a, b) => a + b, 0);
      const page = file.slice(at, at + 27 + n + body);
      const crc = v.getUint32(22, true);
      page.fill(0, 22, 26);
      expect(oggCrc(page)).toBe(crc);
      expect(v.getUint32(18, true)).toBe(pages++);
      last = Number(v.getBigInt64(6, true));
      at += 27 + n + body;
    }
    expect(last).toBe(312 + 114000);
  });
});

describe('limiteur', () => {
  const run = (input: Float32Array, enabled = true) => {
    const core = new LimiterCore(48000);
    const out = [new Float32Array(input.length), new Float32Array(input.length)];
    for (let i = 0; i < input.length; i += 128) {
      const n = Math.min(128, input.length - i);
      core.process([input.subarray(i, i + n)], out.map((o) => o.subarray(i, i + n)), n, 0.5, enabled);
    }
    return { out: out[0]!, latency: core.latency as number };
  };
  it('ne dépasse jamais le plafond, même sur des pics isolés et du bruit fort', () => {
    let s = 7;
    const x = Float32Array.from({ length: 48000 }, (_, i) => { s = (s * 16807) % 2147483647; return (s / 2147483647 * 2 - 1) * (i % 5000 < 900 ? 4 : 0.3); });
    x[20000] = 40;
    const { out } = run(x);
    expect(Math.max(...out.map(Math.abs))).toBeLessThanOrEqual(0.5 + 1e-6);
  });
  it('laisse intact un signal faible, avec le retard annoncé', () => {
    const x = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i / 20) * 0.4);
    const { out, latency } = run(x);
    for (let i = latency; i < 4000; i++) expect(out[i]).toBeCloseTo(x[i - latency]!, 5);
  });
  it('garde la même latence quand il est contourné', () => {
    const x = new Float32Array(1000); x[10] = 3;
    const { out, latency } = run(x, false);
    expect(out.indexOf(3)).toBe(10 + latency);
  });
});

describe('planificateur', () => {
  it('convertit ticks et secondes dans les deux sens', () => {
    const s = { time: 10, tick: 960, endTick: Infinity, bpm: 90, scheduledTo: 0 };
    expect(timeAt(s, 960 * 4)).toBeCloseTo(12, 9);
    expect(tickAt(s, 12)).toBeCloseTo(960 * 4, 6);
  });
  it('ne programme chaque note qu\'une fois à travers des fenêtres contiguës', () => {
    const clip = midiClip('m', { notes: Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, tick: i * 77, duration: 100, pitch: 60, velocity: 90 })) });
    let count = 0;
    for (let t = 0; t < 4000; t += 13.7) count += notesInRange(clip, t, t + 13.7).length;
    expect(count).toBe(clip.notes.filter((n) => n.tick < clip.duration).length);
  });
  it('coupe les notes à la fin du clip', () => {
    const clip = midiClip('m', { start: 100, duration: 200, notes: [{ id: 'a', tick: 150, duration: 500, pitch: 60, velocity: 90 }] });
    expect(notesInRange(clip, 0, 1000)[0]).toMatchObject({ start: 250, end: 300 });
  });
  it('calcule les fondus', () => {
    const c = audioClip('c', { durationSec: 4, fadeInSec: 1, fadeOutSec: 2 });
    expect([0, 0.5, 1, 2, 3, 4].map((x) => fadeGain(c, x))).toEqual([0, 0.5, 1, 1, 0.5, 0]);
  });
});

describe('corde pincée', () => {
  const shape = { tone: 0.5, decay: 4, position: 0.18 };
  /** Fréquence par autocorrélation sur plusieurs périodes, avec un sommet interpolé. */
  const measure = (x: Float32Array, rate: number, hz: number): number => {
    const turns = Math.max(1, Math.floor(0.05 * hz)), centre = Math.round((rate / hz) * turns), from = Math.round(rate * 0.1);
    const at = (lag: number) => { let s = 0; for (let i = from; i < from + 8000; i++) s += x[i]! * x[i + lag]!; return s; };
    const reach = Math.max(2, Math.floor(rate / hz / 3));
    let best = centre;
    for (let l = centre - reach; l <= centre + reach; l++) if (at(l) > at(best)) best = l;
    const [a, b, c] = [at(best - 1), at(best), at(best + 1)];
    return (rate * turns) / (best + (a - c) / (2 * (a - 2 * b + c)));
  };
  it.each([28, 40, 52, 64, 76, 88])('accorde la note %i à 4 centièmes de demi-ton près', (pitch) => {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    expect(Math.abs(1200 * Math.log2(measure(pluckSamples(48000, hz, shape), 48000, hz) / hz))).toBeLessThan(4);
  });
  it('décroît, reste bornée et se répète à l\'identique', () => {
    const x = pluckSamples(48000, 220, shape);
    const rms = (s: number) => Math.hypot(...x.subarray(s * 48000, s * 48000 + 4800));
    expect(Math.max(...[0, 1, 2].map((i) => Math.max(...x.subarray(i * 48000, (i + 1) * 48000).map(Math.abs))))).toBeLessThanOrEqual(1);
    expect(rms(2)).toBeLessThan(rms(0.1) * 0.3);
    expect(Math.abs(x.at(-1)!)).toBe(0);
    expect(pluckSamples(48000, 220, shape)).toEqual(x);
  });
  it('reconnaît chaque son de la liste, sans doublon', () => {
    for (const s of SOUNDS) expect(soundOf(s.instrument)?.name).toBe(s.name);
    expect(soundOf({ ...SOUNDS[0]!.instrument, params: { ...SOUNDS[0]!.instrument.params, decay: 3.21 } })).toBeUndefined();
  });
});
