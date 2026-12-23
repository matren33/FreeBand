/**
 * Couleurs des clips : les amorces de bande magnétique, seules teintes de l'écran.
 * L'encre des formes d'onde est sombre sur la bande claire.
 */
export const TAPE = ['#e6c34a', '#6aa5d8', '#e0685a', '#6fb784', '#d9d6cf', '#dd9250'] as const;
export const tape = (color: number): string => TAPE[color % TAPE.length]!;

export const INK = '#151515';
export const C = {
  ground: '#121212', panel: '#1b1b1b', raised: '#282828', line: '#2a2a2a', beat: '#1f1f1f', bar: '#333333',
  text: '#ffffff', soft: '#b4b4b4', meta: '#949494', cursor: '#ffffff', danger: '#ff6f61',
} as const;
export const FONT = '"Archivo Variable", system-ui, sans-serif';
