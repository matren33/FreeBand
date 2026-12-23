import type { Track } from '../model/schema';

const PATHS = {
  play: 'M4.5 3v10l8.5-5z', stop: 'M4 4h8v8H4z', start: 'M4 3v10M13 3.5v9L6.5 8z',
  loop: 'M3 7a3 3 0 0 1 3-3h7M11 2l2 2-2 2M13 9a3 3 0 0 1-3 3H3M5 14l-2-2 2-2', metronome: 'M5.5 2.5h5L13 13.5H3zM8 10l4-7',
  undo: 'M6 3 3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6', redo: 'm10 3 3 3-3 3M13 6H6.5a3.5 3.5 0 0 0 0 7H10',
  plus: 'M8 3v10M3 8h10', minus: 'M3 8h10', menu: 'M3 4.5h10M3 8h10M3 11.5h10', check: 'm3.5 8.5 3 3 6-7', right: 'm6 4 4 4-4 4',
  piano: 'M2.5 3.5h11v9h-11zM6.2 3.5v9M9.8 3.5v9M5.2 3.5h2v4.5h-2zM8.8 3.5h2v4.5h-2z', close: 'm4 4 8 8M12 4l-8 8', up: 'm4 10 4-4 4 4', down: 'm4 6 4 4 4-4',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7v4M9.3 7v4',
  power: 'M8 2.5v5M4.6 4.6a4.8 4.8 0 1 0 6.8 0', curve: 'M2.5 12.5C6 12.5 6 4 9 4s2 4 4.5 4',
  in: 'M7 4v6M4 7h6M10.5 10.5 14 14M12 7A5 5 0 1 1 2 7a5 5 0 0 1 10 0', out: 'M4 7h6M10.5 10.5 14 14M12 7A5 5 0 1 1 2 7a5 5 0 0 1 10 0',
} as const;
const SOLID = new Set(['play', 'stop']);
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill={SOLID.has(name) ? 'currentColor' : 'none'}
    stroke={SOLID.has(name) ? 'none' : 'currentColor'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d={PATHS[name]} />
  </svg>
);

/** Dessin et nom de chaque sorte de piste, déduits de son instrument. */
const SORTS = {
  audio: ['Audio', 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.500V21M8.5 21h7'],
  keys: ['Clavier', 'M3 5.500h18v13H3zM9 18.500v-5M15 18.500v-5M7.5 5.500v8h3v-8M13.5 5.500v8h3v-8'],
  guitar: ['Guitare', 'M13.5 10.500c-1.2-1.6-3.6-1.7-4.8-.3-.7.8-.6 1.6-1.6 2-1.4.5-2.7.7-3.5 2-1.3 2-.6 4.3.7 5.500s3.5 2 5.5.7c1.3-.8 1.5-2.1 2-3.5.4-1 1.2-.9 2-1.6 1.4-1.2 1.3-3.6-.3-4.800zM10 14l9-9M17.5 3.500l3 3M7 15.500l1.5 1.5'],
  bass: ['Basse', 'M11.5 12.5 9 8.500c-1.5 1-1 3.2-2.5 4.3-2.5 1.7-4.5 3.2-3 6 1.7 3 5 2 6.5-.5 1-1.7 3.5-1.2 5-2.800l-3.5-3zM11.5 12.500l7-7M17 3.500l3.5 3.5 1-3-1.5-1.500zM6.5 15l2.5 2.5'],
  drums: ['Batterie', 'M4 12c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 12v5.500c0 1.7 3.6 3 8 3s8-1.3 8-3V12M4.5 3l6 8M19.5 3l-6 8'],
  synth: ['Synthé', 'M3 17 9 7v10l6-10v10l6-10v10'],
  bus: ['Bus', 'M3 5c7 0 5 7 11 7h7M3 19c7 0 5-7 11-7M3 12h11M18 9l3 3-3 3'],
} as const;
type Sort = keyof typeof SORTS;

const sortOf = ({ kind, instrument }: Pick<Track, 'kind' | 'instrument'>): Sort => {
  if (kind !== 'instrument') return kind;
  if (instrument?.type === 'pluck') return instrument.params.strings ? 'bass' : 'guitar';
  return instrument?.type ?? 'synth';
};

export function TrackIcon({ track, color }: { track: Pick<Track, 'kind' | 'instrument'>; color?: string }) {
  const [label, path] = SORTS[sortOf(track)];
  return (
    <svg class="track-icon" width="24" height="24" viewBox="0 0 24 24" role="img" aria-label={label} fill="none" stroke={color ?? 'currentColor'} stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <title>{label}</title><path d={path} />
    </svg>
  );
}
