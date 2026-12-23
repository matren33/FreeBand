import type { EffectType, InstrumentType } from './schema';

/** Description d'un paramètre : sert à la validation, au moteur audio et à l'interface. */
export interface ParamSpec {
  label: string;
  min: number;
  max: number;
  default: number;
  unit: '' | 'dB' | 'Hz' | 's' | 'ms' | '%' | ':1' | 'Q' | 'ct' | 'dt';
  /** Échelle du curseur. */
  scale?: 'log';
  /** Choix discrets : la valeur est l'indice. */
  options?: string[];
  /** Pas du bouton, pour les valeurs entières. */
  step?: number;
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
  eq: 'Égaliseur', eq3: 'EQ 3 bandes', graphicEq: 'EQ graphique', filter: 'Filtre', autoFilter: 'Filtre mouvant', exciter: 'Exciteur',
  compressor: 'Compresseur', opto: 'Compresseur optique', multiband: 'Multibande', maximizer: 'Maximiseur', gate: 'Porte de bruit', deesser: 'Dé-esseur', transient: 'Transitoires',
  autoTune: 'Correction de justesse', pitch: 'Hauteur', octaver: 'Octaveur', doubler: 'Doubleur',
  saturation: 'Saturation', distortion: 'Distorsion', amp: 'Ampli guitare', bitcrusher: 'Bitcrusher', ringMod: 'Modulateur en anneau',
  chorus: 'Chorus', flanger: 'Flanger', phaser: 'Phaser', tremolo: 'Trémolo', vibrato: 'Vibrato', rotary: 'Cabine tournante',
  delay: 'Délai', pingPong: 'Délai ping-pong', tapeEcho: 'Écho à bande', reverb: 'Réverbération', space: 'Espaces', shimmer: 'Shimmer',
  stereo: 'Largeur stéréo', autoPan: 'Panoramique auto', utility: 'Utilitaire',
};

/** Rangement du catalogue d'effets, avec une phrase pour choisir. */
export const EFFECT_GROUPS: readonly [string, readonly (readonly [EffectType, string])[]][] = [
  ['Voix et hauteur', [
    ['autoTune', 'Ramène la voix sur la gamme'], ['pitch', 'Monte ou descend sans changer la durée'], ['doubler', 'Ajoute deux voix légèrement désaccordées'],
    ['octaver', 'Ajoute l\'octave du dessous ou du dessus'], ['deesser', 'Adoucit les « s » et les « ch »'],
  ]],
  ['Timbre', [
    ['eq', 'Coupe-bas, graves, médium réglable, aigus'], ['eq3', 'Trois boutons, pour aller vite'], ['graphicEq', 'Sept curseurs à fréquences fixes'],
    ['filter', 'Passe-bas, passe-haut, passe-bande'], ['autoFilter', 'Filtre qui s\'ouvre et se ferme seul'], ['exciter', 'Ajoute de la brillance'],
  ]],
  ['Dynamique', [
    ['compressor', 'Réduit les écarts de volume'], ['opto', 'Compression douce, deux boutons'], ['multiband', 'Compresse graves, médiums et aigus à part'],
    ['maximizer', 'Plus fort sans dépasser le plafond'], ['gate', 'Coupe le bruit entre les phrases'], ['transient', 'Plus ou moins d\'attaque et de tenue'],
  ]],
  ['Saturation', [
    ['saturation', 'Chaleur, grain léger'], ['distortion', 'Dure, fuzz ou repliée'], ['amp', 'Tête d\'ampli et haut-parleur'],
    ['bitcrusher', 'Son de vieille console'], ['ringMod', 'Timbre métallique, robot'],
  ]],
  ['Modulation', [
    ['chorus', 'Épaissit et élargit'], ['flanger', 'Balayage d\'avion'], ['phaser', 'Balayage doux'],
    ['tremolo', 'Le volume bat'], ['vibrato', 'La hauteur ondule'], ['rotary', 'Haut-parleur d\'orgue qui tourne'],
  ]],
  ['Espace', [
    ['reverb', 'Résonance d\'une salle'], ['space', 'Pièce, plaque, cathédrale, inversée, coupée'], ['shimmer', 'Réverbération qui monte à l\'octave'],
    ['delay', 'Répétitions'], ['pingPong', 'Répétitions gauche, droite'], ['tapeEcho', 'Répétitions usées qui flottent'],
  ]],
  ['Stéréo et outils', [
    ['stereo', 'Élargit, garde les graves au centre'], ['autoPan', 'Voyage de gauche à droite'], ['utility', 'Gain, phase, mono'],
  ]],
];

const mix = (def: number) => p('Mélange', 0, 1, def, '%', auto);
const rate = (def: number, max = 12) => p('Vitesse', 0.05, max, def, 'Hz', autoLog);
const depth = (def: number) => p('Profondeur', 0, 1, def, '%', auto);
const band = (label: string) => p(label, -15, 15, 0, 'dB', auto);
const NOTES = ['Do', 'Do#', 'Ré', 'Ré#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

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
  eq3: { low: band('Graves'), mid: band('Médium'), high: band('Aigus'), midFreq: p('Balayage', 200, 6000, 1000, 'Hz', autoLog) },
  graphicEq: { bandA: band('100'), bandB: band('200'), bandC: band('400'), bandD: band('800'), bandE: band('1,6k'), bandF: band('3,2k'), bandG: band('6,4k'), level: p('Niveau', -15, 15, 0, 'dB', auto) },
  filter: {
    type: p('Type', 0, 3, 0, '', { options: ['Passe-bas', 'Passe-haut', 'Passe-bande', 'Coupe-bande'] }),
    freq: p('Fréquence', 30, 18000, 1200, 'Hz', autoLog), resonance: p('Résonance', 0.5, 18, 2, 'Q', auto),
  },
  autoFilter: { rate: rate(0.5), depth: depth(0.6), freq: p('Fréquence', 100, 6000, 700, 'Hz', autoLog), resonance: p('Résonance', 0.5, 18, 6, 'Q', auto), mix: mix(1) },
  exciter: { freq: p('Fréquence', 1500, 10000, 3500, 'Hz', autoLog), drive: p('Drive', 0, 30, 14, 'dB'), amount: p('Quantité', 0, 1, 0.3, '%', auto) },
  opto: { squeeze: p('Pression', 0, 1, 0.4, '%', auto), gain: p('Gain', -12, 24, 0, 'dB'), mode: p('Mode', 0, 1, 0, '', { options: ['Compresser', 'Limiter'] }) },
  multiband: {
    low: p('Graves', 0, 1, 0.4, '%', auto), mid: p('Médiums', 0, 1, 0.4, '%', auto), high: p('Aigus', 0, 1, 0.4, '%', auto),
    lowFreq: p('Coupure basse', 60, 600, 200, 'Hz', { scale: 'log' }), highFreq: p('Coupure haute', 1000, 10000, 3000, 'Hz', { scale: 'log' }), output: p('Sortie', -12, 12, 0, 'dB'),
  },
  maximizer: { gain: p('Gain', 0, 24, 6, 'dB'), ceiling: p('Plafond', -12, 0, -1, 'dB') },
  gate: {
    threshold: p('Seuil', -80, 0, -45, 'dB', auto), range: p('Réduction', -80, 0, -80, 'dB', auto),
    attack: p('Attaque', 0.0005, 0.1, 0.002, 's', autoLog), hold: p('Maintien', 0, 0.5, 0.05, 's', auto), release: p('Relâchement', 0.01, 2, 0.12, 's', autoLog),
  },
  deesser: { frequency: p('Fréquence', 2000, 12000, 6000, 'Hz', autoLog), threshold: p('Seuil', -60, 0, -30, 'dB', auto), range: p('Réduction', 0, 24, 10, 'dB', auto) },
  transient: { attack: p('Attaque', -15, 15, 6, 'dB', auto), sustain: p('Tenue', -15, 15, 0, 'dB', auto), output: p('Sortie', -24, 12, 0, 'dB') },
  autoTune: {
    key: p('Tonalité', 0, 11, 0, '', { options: NOTES }), scale: p('Gamme', 0, 4, 0, '', { options: ['Chromatique', 'Majeure', 'Mineure', 'Pentatonique majeure', 'Pentatonique mineure'] }),
    amount: p('Correction', 0, 1, 1, '%', auto), speed: p('Lenteur', 0, 0.4, 0.02, 's', auto), mix: mix(1),
  },
  pitch: { semitones: p('Demi-tons', -12, 12, 5, 'dt', { automatable: true, step: 1 }), cents: p('Finesse', -100, 100, 0, 'ct', auto), mix: mix(1) },
  octaver: { low: p('Octave basse', 0, 1, 0.6, '%', auto), high: p('Octave haute', 0, 1, 0, '%', auto), dry: p('Direct', 0, 1, 1, '%', auto) },
  doubler: { detune: p('Désaccord', 0, 40, 12, 'ct', auto), time: p('Écart', 0.005, 0.05, 0.018, 's', auto), width: p('Largeur', 0, 1, 0.8, '%', auto), mix: mix(0.4) },
  distortion: {
    type: p('Type', 0, 2, 0, '', { options: ['Dure', 'Fuzz', 'Repliée'] }), drive: p('Drive', 0, 48, 22, 'dB'),
    tone: p('Timbre', 500, 16000, 6000, 'Hz', autoLog), output: p('Sortie', -36, 6, -12, 'dB'), mix: mix(1),
  },
  amp: {
    drive: p('Gain', 0, 48, 20, 'dB'), bass: p('Basses', -15, 15, 0, 'dB', auto), mid: p('Médiums', -15, 15, 0, 'dB', auto), treble: p('Aigus', -15, 15, 0, 'dB', auto),
    output: p('Volume', -36, 6, -10, 'dB'), cab: p('Haut-parleur', 0, 1, 1, '', { options: ['Sans', 'Avec'] }),
  },
  bitcrusher: { bits: p('Bits', 1, 16, 8, '', { automatable: true, step: 1 }), rate: p('Fréquence', 500, 48000, 9000, 'Hz', autoLog), mix: mix(1) },
  ringMod: { freq: p('Fréquence', 10, 4000, 220, 'Hz', autoLog), mix: mix(0.6) },
  chorus: { rate: rate(0.8), depth: depth(0.4), width: p('Largeur', 0, 1, 0.8, '%', auto), mix: mix(0.45) },
  flanger: { rate: rate(0.25), depth: depth(0.8), feedback: p('Réinjection', 0, 0.92, 0.5, '%', auto), mix: mix(0.5) },
  phaser: { rate: rate(0.4), depth: depth(0.6), freq: p('Fréquence', 200, 4000, 800, 'Hz', autoLog), mix: mix(0.5) },
  tremolo: { rate: rate(5, 20), depth: depth(0.6), shape: p('Forme', 0, 2, 0, '', { options: ['Sinus', 'Triangle', 'Carré'] }) },
  vibrato: { rate: rate(5), depth: depth(0.25) },
  rotary: { rate: rate(5.5, 9), depth: depth(0.6), mix: mix(1) },
  pingPong: { time: p('Temps', 0.02, 1.5, 0.3, 's', auto), feedback: p('Réinjection', 0, 0.92, 0.5, '%', auto), tone: p('Timbre', 500, 16000, 6000, 'Hz', autoLog), mix: mix(0.3) },
  tapeEcho: {
    time: p('Temps', 0.03, 1.5, 0.32, 's', auto), feedback: p('Réinjection', 0, 1, 0.45, '%', auto), wow: p('Pleurage', 0, 1, 0.3, '%', auto),
    tone: p('Timbre', 500, 8000, 2800, 'Hz', autoLog), mix: mix(0.3),
  },
  space: {
    type: p('Lieu', 0, 4, 1, '', { options: ['Pièce', 'Plaque', 'Cathédrale', 'Inversée', 'Coupée'] }),
    size: p('Taille', 0.3, 2, 1, '', { scale: 'log' }), tone: p('Timbre', 500, 16000, 8000, 'Hz', autoLog), mix: mix(0.3),
  },
  shimmer: { decay: p('Durée', 1, 8, 4, 's'), amount: p('Octave', 0, 1, 0.6, '%', auto), tone: p('Timbre', 500, 16000, 6000, 'Hz', autoLog), mix: mix(0.35) },
  stereo: { width: p('Largeur', 0, 2, 1.3, '%', auto), spread: p('Étalement', 0, 1, 0.2, '%', auto), bassMono: p('Graves au centre', 20, 500, 120, 'Hz', autoLog) },
  autoPan: { rate: rate(0.5), depth: depth(0.8) },
  utility: { gain: p('Gain', -36, 24, 0, 'dB'), phase: p('Phase', 0, 1, 0, '', { options: ['Normale', 'Inversée'] }), channels: p('Canaux', 0, 1, 0, '', { options: ['Stéréo', 'Mono'] }) },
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
