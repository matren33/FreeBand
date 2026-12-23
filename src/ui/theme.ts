/**
 * Couleurs des clips : les amorces de bande magnétique, seules teintes de l'écran.
 * L'encre des formes d'onde est sombre sur la bande claire.
 */
export const TAPE = [
  '#e6c34a', '#6aa5d8', '#e0685a', '#6fb784', '#d9d6cf', '#dd9250', '#a98bdc', '#55bdb5',
  '#e08bb0', '#b4cc5a', '#7d8fe0', '#f0b3a0', '#8fd0ea', '#cc73c4', '#b98a67', '#9a9a9a',
] as const;
/** Ordre du nuancier, par teinte : deux lignes de huit. Le projet garde le numéro, qui ne change jamais. */
export const SWATCHES: readonly [number, string][] = [
  [2, 'Rouge'], [11, 'Saumon'], [5, 'Orange'], [14, 'Brun'], [0, 'Jaune'], [9, 'Citron vert'], [3, 'Vert'], [7, 'Turquoise'],
  [12, 'Bleu ciel'], [1, 'Bleu'], [10, 'Indigo'], [6, 'Violet'], [13, 'Magenta'], [8, 'Rose'], [4, 'Crème'], [15, 'Gris'],
];
export const tape = (color: number): string => TAPE[color % TAPE.length]!;

export const INK = '#151515';
export const C = {
  ground: '#121212', lane: '#0c0c0c', panel: '#1b1b1b', raised: '#282828', line: '#2a2a2a', beat: '#1f1f1f', bar: '#333333',
  text: '#ffffff', soft: '#b4b4b4', meta: '#949494', cursor: '#ffffff', danger: '#ff6f61',
} as const;
export const FONT = '"Archivo Variable", system-ui, sans-serif';
