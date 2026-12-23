import { PPQ, type Clip, type Project, type Tempo } from './schema';

export const ticksToSeconds = (ticks: number, bpm: number): number => (ticks / PPQ) * (60 / bpm);
export const secondsToTicks = (seconds: number, bpm: number): number => (seconds * bpm * PPQ) / 60;

export const ticksPerBeat = (t: Tempo): number => (PPQ * 4) / t.denominator;
export const ticksPerBar = (t: Tempo): number => ticksPerBeat(t) * t.numerator;

/** Arrondi à la microseconde : représentation stable dans le JSON. */
export const roundSec = (s: number): number => Math.round(s * 1e6) / 1e6;

export function clipTicks(clip: Clip, bpm: number): number {
  return clip.kind === 'midi' ? clip.duration : Math.max(1, Math.round(secondsToTicks(clip.durationSec, bpm)));
}
export const clipEnd = (clip: Clip, bpm: number): number => clip.start + clipTicks(clip, bpm);

/** Fin du dernier clip, en ticks. */
export function projectEnd(project: Project): number {
  let end = 0;
  for (const t of project.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c, project.tempo.bpm));
  return end;
}

/** Valeurs de grille, en fraction de ronde. 0 : grille désactivée. */
export const SNAP_VALUES = [0, 1, 2, 4, 8, 16, 32] as const;

export function snapTicks(tick: number, division: number, mode: 'round' | 'floor' = 'round'): number {
  if (division <= 0) return Math.max(0, Math.round(tick));
  const step = (PPQ * 4) / division;
  return Math.max(0, Math[mode](tick / step) * step);
}

/** Affichage « mesure.temps.centième ». */
export function formatPosition(tick: number, tempo: Tempo): string {
  const beat = ticksPerBeat(tempo);
  const bar = ticksPerBar(tempo);
  const t = Math.max(0, Math.floor(tick));
  const cents = Math.floor(((t % beat) / beat) * 100);
  return `${Math.floor(t / bar) + 1}.${Math.floor((t % bar) / beat) + 1}.${String(cents).padStart(2, '0')}`;
}

export function formatSeconds(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}
