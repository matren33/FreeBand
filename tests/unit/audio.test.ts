import { describe, expect, it } from 'vitest';
import { pluckSamples } from '../../src/audio/pluck';
import { SOUNDS, soundOf } from '../../src/model/sounds';
import { muxOggOpus, oggCrc, opusHead } from '../../src/audio/ogg';
import { fadeGain, notesInRange, tickAt, timeAt } from '../../src/audio/scheduler';
import { encodeWav } from '../../src/audio/wav';
import { LimiterCore } from '../../public/worklets/limiter.js';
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
