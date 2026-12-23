import { createInstrument } from './factory';
import type { Instrument } from './schema';

/** Instrument prêt à jouer. `octave` est l'octave jouée par le clavier de l'ordinateur. */
export interface Sound { name: string; group: 'Claviers' | 'Cordes' | 'Synthés' | 'Percussions'; octave: number; instrument: Instrument }

const sound = (group: Sound['group'], name: string, octave: number, ...args: Parameters<typeof createInstrument>): Sound => ({ group, name, octave, instrument: createInstrument(...args) });

export const SOUNDS: readonly Sound[] = [
  sound('Claviers', 'Piano électrique', 4, 'keys'),
  sound('Claviers', 'Orgue', 4, 'synth', { wave: 1, detune: 3, cutoff: 1900, resonance: 0.5, envAmount: 0, attack: 0.006, sustain: 1, release: 0.06 }),
  sound('Claviers', 'Marimba', 4, 'keys', { ratio: 4, brightness: 0.8, decay: 0.45, release: 0.4 }),
  sound('Claviers', 'Cloches', 5, 'keys', { ratio: 3.5, brightness: 2.6, decay: 4.5, release: 1.6 }),
  sound('Cordes', 'Guitare acoustique', 3, 'pluck'),
  sound('Cordes', 'Guitare électrique', 3, 'pluck', { tone: 0.72, decay: 7, position: 0.12, body: 0.1, release: 0.18 }),
  sound('Cordes', 'Guitare nylon', 3, 'pluck', { tone: 0.28, decay: 3, position: 0.3, body: 0.7, release: 0.3 }),
  sound('Cordes', 'Basse électrique', 2, 'pluck', { strings: 1, tone: 0.34, decay: 6, position: 0.2, body: 0.3, release: 0.12 }),
  sound('Cordes', 'Ensemble à cordes', 4, 'synth', { wave: 0, detune: 14, cutoff: 2600, resonance: 0.6, envAmount: 0.3, attack: 0.32, decay: 0.8, sustain: 0.85, release: 0.7 }),
  sound('Synthés', 'Synthé scie', 4, 'synth'),
  sound('Synthés', 'Basse synthé', 2, 'synth', { wave: 1, cutoff: 620, resonance: 4, sustain: 0.5, release: 0.08, detune: 4 }),
  sound('Synthés', 'Flûte synthé', 5, 'synth', { wave: 2, detune: 2, cutoff: 4200, resonance: 0.5, envAmount: 0.2, attack: 0.05, sustain: 0.9, release: 0.16 }),
  sound('Percussions', 'Batterie', 2, 'drums'),
];

/** Son qui correspond exactement aux réglages, ou `undefined` si la personne les a modifiés. */
export const soundOf = (i: Instrument): Sound | undefined =>
  SOUNDS.find((s) => s.instrument.type === i.type && Object.entries(s.instrument.params).every(([k, v]) => i.params[k] === v));
