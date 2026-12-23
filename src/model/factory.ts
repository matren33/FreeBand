import { newId } from './ids';
import { defaultParams, EFFECT_SPECS, INSTRUMENT_SPECS } from './params';
import {
  PPQ, SCHEMA_ID, SCHEMA_VERSION,
  type Effect, type EffectType, type Instrument, type InstrumentType, type MidiClip, type Note, type Project,
  type Track, type TrackKind,
} from './schema';

export function createInstrument(type: InstrumentType, params: Record<string, number> = {}): Instrument {
  return { type, params: { ...defaultParams(INSTRUMENT_SPECS[type]), ...params } };
}

export function createEffect(type: EffectType, order: number, params: Record<string, number> = {}): Effect {
  return { id: newId('fx'), type, order, enabled: true, params: { ...defaultParams(EFFECT_SPECS[type]), ...params } };
}

/** Nombre de couleurs de piste proposées. */
export const TRACK_COLORS = 16;

export function createTrack(kind: TrackKind, name: string, order: number, color: number): Track {
  return {
    id: newId('trk'), name, kind, order, color,
    volumeDb: 0, pan: 0, mute: false, solo: false, output: 'master',
    ...(kind === 'instrument' ? { instrument: createInstrument('synth') } : {}),
    effects: [], automation: [], clips: [],
  };
}

export function createProject(name = 'Sans titre'): Project {
  return {
    schema: SCHEMA_ID,
    version: SCHEMA_VERSION,
    id: newId('prj'),
    name,
    tempo: { bpm: 120, numerator: 4, denominator: 4 },
    loop: { enabled: false, start: 0, end: PPQ * 16 },
    tracks: [],
    master: { volumeDb: 0, effects: [], limiter: { enabled: true, ceilingDb: -1 } },
    assets: {},
  };
}

/** Notes compactes : [temps en noires, durée en noires, hauteur, vélocité]. */
function clip(name: string, bars: number, notes: [number, number, number, number][], startBar = 0): MidiClip {
  return {
    id: newId('clp'), kind: 'midi', name, start: startBar * 4 * PPQ, duration: bars * 4 * PPQ, muted: false,
    notes: notes.map(([t, d, pitch, velocity]): Note => ({
      id: newId('n'), tick: Math.round(t * PPQ), duration: Math.round(d * PPQ), pitch, velocity,
    })),
  };
}

/** Projet de départ : huit mesures jouables sans micro ni fichier. */
export function createDemoProject(): Project {
  const project = createProject('Quai numéro trois');
  project.tempo.bpm = 96;
  project.loop = { enabled: true, start: 0, end: 8 * 4 * PPQ };

  const drums = createTrack('instrument', 'Batterie', 1, 0);
  drums.instrument = createInstrument('drums');
  const beat: [number, number, number, number][] = [];
  for (let bar = 0; bar < 4; bar++) {
    const b = bar * 4;
    beat.push([b, 0.25, 36, 112], [b + 2.5, 0.25, 36, 92], [b + 1, 0.25, 38, 104], [b + 3, 0.25, 38, 108]);
    for (let i = 0; i < 8; i++) beat.push([b + i / 2, 0.2, 42, i % 2 ? 58 : 84]);
    if (bar === 3) beat.push([b + 3.5, 0.4, 46, 90]);
  }
  drums.clips.push(clip('Rythme A', 4, beat), clip('Rythme A', 4, beat, 4));

  const bass = createTrack('instrument', 'Basse', 2, 1);
  bass.instrument = createInstrument('synth', { wave: 1, cutoff: 620, resonance: 4, sustain: 0.5, release: 0.08, detune: 4 });
  const roots = [33, 29, 36, 31];
  const line = roots.flatMap((r, bar): [number, number, number, number][] => [
    [bar * 4, 0.9, r, 104], [bar * 4 + 1.5, 0.4, r, 84], [bar * 4 + 2.5, 0.9, r + 12, 92], [bar * 4 + 3.5, 0.4, r + 7, 86],
  ]);
  bass.clips.push(clip('Ligne', 4, line), clip('Ligne', 4, line, 4));
  bass.effects.push(createEffect('compressor', 1, { threshold: -22, ratio: 4 }));

  const keys = createTrack('instrument', 'Clavier', 3, 2);
  keys.instrument = createInstrument('keys');
  keys.volumeDb = -8;
  const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [55, 60, 64, 67], [55, 59, 62, 65]];
  const pads = chords.flatMap((c, bar) => c.flatMap((n): [number, number, number, number][] => [
    [bar * 4, 1.4, n, 78], [bar * 4 + 2.5, 1.2, n, 66],
  ]));
  keys.clips.push(clip('Accords', 4, pads), clip('Accords', 4, pads, 4));

  const lead = createTrack('instrument', 'Mélodie', 4, 3);
  lead.instrument = createInstrument('synth', { wave: 2, cutoff: 4200, attack: 0.02, release: 0.35 });
  lead.volumeDb = -10;
  lead.pan = 0.2;
  lead.clips.push(clip('Thème', 4, [
    [0, 1, 76, 90], [1.5, 0.5, 74, 80], [2, 1.5, 72, 86], [4, 1, 69, 84], [5.5, 0.5, 72, 80], [6, 2, 74, 88],
    [8, 1, 76, 92], [9.5, 0.5, 79, 88], [10, 1.5, 76, 84], [12, 1.5, 74, 86], [14, 2, 71, 78],
  ], 4));
  lead.effects.push(createEffect('delay', 1, { time: 0.46875, feedback: 0.38, mix: 0.28 }));

  const room = createTrack('bus', 'Pièce', 5, 4);
  room.effects.push(createEffect('reverb', 1, { decay: 1.6, mix: 0.3 }));
  keys.output = room.id;
  lead.output = room.id;

  project.tracks.push(drums, bass, keys, lead, room);
  return project;
}
