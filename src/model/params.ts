import type { EffectType, InstrumentType } from './schema';

/** Description d'un paramètre : sert à la validation, au moteur audio et à l'interface. */
export interface ParamSpec {
  label: string;
  min: number;
  max: number;
  default: number;
  unit: '' | 'dB' | 'Hz' | 's' | 'ms' | '%' | ':1' | 'Q' | 'ct';
  /** Échelle du curseur. */
  scale?: 'log';
  /** Choix discrets : la valeur est l'indice. */
  options?: string[];
  /** Le paramètre est un AudioParam, donc automatisable. */
  automatable?: boolean;
}

export type ParamSpecs = Record<string, ParamSpec>;

const p = (
  label: string, min: number, max: number, def: number,
  unit: ParamSpec['unit'] = '', extra: Partial<ParamSpec> = {},
): ParamSpec => ({ label, min, max, default: def, unit, ...extra });

const auto = { automatable: true } as const;
const autoLog = { automatable: true, scale: 'log' } as const;

export const VOLUME_SPEC = p('Volume', -60, 6, 0, 'dB', auto);
export const PAN_SPEC = p('Panoramique', -1, 1, 0, '', auto);

export const EFFECT_LABELS: Record<EffectType, string> = {
  eq: 'Égaliseur',
  compressor: 'Compresseur',
  reverb: 'Réverbération',
  delay: 'Délai',
  saturation: 'Saturation',
};

export const EFFECT_SPECS: Record<EffectType, ParamSpecs> = {
  eq: {
    lowCut: p('Coupe-bas', 20, 1000, 20, 'Hz', autoLog),
    lowGain: p('Graves', -18, 18, 0, 'dB', auto),
    midFreq: p('Médium', 200, 8000, 1000, 'Hz', autoLog),
    midGain: p('Gain médium', -18, 18, 0, 'dB', auto),
    midQ: p('Largeur', 0.3, 8, 1, 'Q', autoLog),
    highGain: p('Aigus', -18, 18, 0, 'dB', auto),
  },
  compressor: {
    threshold: p('Seuil', -60, 0, -18, 'dB', auto),
    ratio: p('Ratio', 1, 20, 3, ':1', auto),
    attack: p('Attaque', 0, 0.2, 0.01, 's', auto),
    release: p('Relâchement', 0.02, 1, 0.2, 's', auto),
    knee: p('Coude', 0, 40, 12, 'dB', auto),
    makeup: p('Gain', -12, 24, 0, 'dB'),
  },
  reverb: {
    decay: p('Durée', 0.2, 8, 1.8, 's'),
    preDelay: p('Pré-délai', 0, 0.2, 0.015, 's', auto),
    tone: p('Timbre', 500, 16000, 7000, 'Hz', autoLog),
    mix: p('Mélange', 0, 1, 0.25, '%', auto),
  },
  delay: {
    time: p('Temps', 0.01, 2, 0.375, 's', auto),
    feedback: p('Réinjection', 0, 0.92, 0.35, '%', auto),
    tone: p('Timbre', 500, 16000, 5000, 'Hz', autoLog),
    mix: p('Mélange', 0, 1, 0.25, '%', auto),
  },
  saturation: {
    drive: p('Drive', 0, 36, 10, 'dB'),
    tone: p('Timbre', 500, 20000, 12000, 'Hz', autoLog),
    output: p('Sortie', -24, 6, -3, 'dB'),
    mix: p('Mélange', 0, 1, 1, '%', auto),
  },
};

export const INSTRUMENT_LABELS: Record<InstrumentType, string> = {
  synth: 'Synthé soustractif',
  keys: 'Clavier FM',
  pluck: 'Corde pincée',
  drums: 'Batterie synthétique',
};

export const INSTRUMENT_SPECS: Record<InstrumentType, ParamSpecs> = {
  synth: {
    wave: p('Forme', 0, 3, 0, '', { options: ['Scie', 'Carré', 'Triangle', 'Sinus'] }),
    detune: p('Désaccord', 0, 50, 8, 'ct'),
    cutoff: p('Filtre', 60, 16000, 3200, 'Hz', { scale: 'log' }),
    resonance: p('Résonance', 0, 18, 2, 'Q'),
    envAmount: p('Enveloppe filtre', 0, 4, 1.2, ''),
    attack: p('Attaque', 0.002, 2, 0.008, 's', { scale: 'log' }),
    decay: p('Déclin', 0.01, 3, 0.25, 's', { scale: 'log' }),
    sustain: p('Maintien', 0, 1, 0.6, '%'),
    release: p('Relâchement', 0.01, 4, 0.2, 's', { scale: 'log' }),
  },
  keys: {
    ratio: p('Rapport FM', 0.5, 12, 2, ''),
    brightness: p('Brillance', 0, 6, 1.4, ''),
    decay: p('Déclin', 0.1, 6, 1.6, 's', { scale: 'log' }),
    release: p('Relâchement', 0.02, 2, 0.25, 's', { scale: 'log' }),
  },
  pluck: {
    strings: p('Accordage', 0, 1, 0, '', { options: ['Guitare', 'Basse'] }),
    tone: p('Brillance', 0, 1, 0.5, '%'),
    decay: p('Déclin', 0.3, 10, 4, 's', { scale: 'log' }),
    position: p('Attaque', 0.05, 0.5, 0.18, '%'),
    body: p('Caisse', 0, 1, 0.55, '%'),
    release: p('Relâchement', 0.02, 2, 0.35, 's', { scale: 'log' }),
  },
  drums: {
    tune: p('Accord', -12, 12, 0, ''),
    decay: p('Durée', 0.4, 2, 1, ''),
    noise: p('Bruit', 0, 1, 0.6, '%'),
  },
};

export function defaultParams(specs: ParamSpecs): Record<string, number> {
  return Object.fromEntries(Object.entries(specs).map(([k, s]) => [k, s.default]));
}

/** Paramètre visé par une courbe d'automation, ou `undefined` si la cible n'existe pas. */
export function automationSpec(
  target: string,
  effects: readonly { id: string; type: EffectType }[],
): ParamSpec | undefined {
  if (target === 'volume') return VOLUME_SPEC;
  if (target === 'pan') return PAN_SPEC;
  const [prefix, effectId, param] = target.split(':');
  if (prefix !== 'fx' || !effectId || !param) return undefined;
  const effect = effects.find((e) => e.id === effectId);
  if (!effect) return undefined;
  const spec = Object.hasOwn(EFFECT_SPECS[effect.type], param) ? EFFECT_SPECS[effect.type][param] : undefined;
  return spec?.automatable ? spec : undefined;
}
