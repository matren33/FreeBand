import type { Track } from '../model/schema';

const PATHS = {
  play: 'M4.5 3v10l8.5-5z', stop: 'M4 4h8v8H4z', start: 'M4 3v10M13 3.5v9L6.5 8z',
  loop: 'M3 7a3 3 0 0 1 3-3h7M11 2l2 2-2 2M13 9a3 3 0 0 1-3 3H3M5 14l-2-2 2-2', metronome: 'M5.5 2.5h5L13 13.5H3zM8 10l4-7',
  undo: 'M6 3 3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6', redo: 'm10 3 3 3-3 3M13 6H6.5a3.5 3.5 0 0 0 0 7H10',
  plus: 'M8 3v10M3 8h10', minus: 'M3 8h10', menu: 'M3 4.5h10M3 8h10M3 11.5h10', check: 'm3.5 8.5 3 3 6-7', right: 'm6 4 4 4-4 4', left: 'm10 4-4 4 4 4', fx: 'M7.500 3.500H3v9M3 8h3.500M9 6.500l4.500 6M13.500 6.500 9 12.500',
  piano: 'M2.5 3.5h11v9h-11zM6.2 3.5v9M9.8 3.5v9M5.2 3.5h2v4.5h-2zM8.8 3.5h2v4.5h-2z', close: 'm4 4 8 8M12 4l-8 8', up: 'm4 10 4-4 4 4', down: 'm4 6 4 4 4-4',
  exit: 'M6.2 4a4.8 4.8 0 1 1 0 8M10 8H1.5M4 5.4 1.5 8 4 10.6', wave: 'M2.5 6.500v3M5.3 4v8M8 2.500v11M10.7 5v6M13.5 6.500v3', sliders: 'M2.5 4.500h5M11 4.500h2.500M2.5 11.500H5M8.5 11.500h5M9.2 2.800v3.400M6.8 9.800v3.4',
  pen: 'M3 13l.7-3L11 2.700l2.3 2.300L6 12.300zM9.5 4.200l2.3 2.3', gear: 'M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0M8 1.800v2M8 12.200v2M1.8 8h2M12.2 8h2M3.6 3.6 5 5M11 11l1.4 1.400M12.4 3.6 11 5M5 11l-1.4 1.4',
  cloud: 'M4.5 12H4a2.8 2.8 0 0 1-.3-5.6 4.4 4.4 0 0 1 8.5-.4A3 3 0 0 1 12 12h-.5M8 13.500V8M5.9 10 8 7.900l2.1 2.1', split: 'M8 1.500v2M8 6v1.500M8 10v1.500M8 13.500v1M2 5h3.500v6H2M14 5h-3.500v6H14', copy: 'M5.5 5.500h8v8h-8zM10.5 5.500v-3h-8v8h3',
  paste: 'M5.5 3H3.500v10.500h9V3h-2M5.5 2h5v2.500h-5z', double: 'M1.5 5h6v6h-6zM8.5 5h6v6h-6z', mute: 'M2.5 6v4H5l3.5 3V3L5 6zM11 6.300l3 3.400M14 6.300l-3 3.4', import: 'M8 2.500v8M4.8 7.5 8 10.600l3.2-3.100M2.5 13.500h11', export: 'M8 10.500v-8M4.8 5.5 8 2.400l3.2 3.100M2.5 13.500h11',
  people: 'M7.8 5.500a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0M1.5 13c0-2.4 1.7-3.8 4-3.800S9.5 10.6 9.5 13M10.3 3.300a2.3 2.3 0 0 1 0 4.400M11.5 9.500c1.8.4 3 1.7 3 3.5',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7v4M9.3 7v4',
  page: 'M3.500 2h6l3 3v9h-9zM6 7.500h4M6 10.500h4',
  image: 'M2.5 3h11v10h-11zM2.5 11l3.300-3.300L9 11l1.700-1.700 2.800 2.700M11 6h.01', more: 'M3 7.500h1v1H3zM7.500 7.500h1v1h-1zM12 7.500h1v1h-1z',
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
