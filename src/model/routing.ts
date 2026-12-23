import type { Id, Project, Track } from './schema';

/** Destination réelle d'une piste : `master` si le bus visé n'existe pas. */
export function outputOf(track: Track, tracks: readonly Track[]): Id | 'master' {
  if (track.output === 'master' || track.output === track.id) return 'master';
  const target = tracks.find((t) => t.id === track.output);
  return target?.kind === 'bus' ? target.id : 'master';
}

/** Vrai si router `from` vers `to` crée une boucle de bus. */
export function wouldCycle(tracks: readonly Track[], from: Id, to: Id | 'master'): boolean {
  const seen = new Set<Id>([from]);
  let current: Id | 'master' = to;
  while (current !== 'master') {
    if (seen.has(current)) return true;
    seen.add(current);
    const track = tracks.find((t) => t.id === current);
    current = track ? outputOf(track, tracks) : 'master';
  }
  return false;
}

/**
 * Répare un routage invalide (bus supprimé, boucle née d'une fusion).
 * Déterministe : les pistes sont visitées par id croissant.
 */
export function repairRouting(project: Project): { project: Project; repaired: Id[] } {
  const repaired: Id[] = [];
  const tracks = project.tracks.map((t) => ({ ...t }));
  for (const t of [...tracks].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (t.output === 'master') continue;
    if (outputOf(t, tracks) === 'master' || wouldCycle(tracks, t.id, t.output)) {
      t.output = 'master';
      repaired.push(t.id);
    }
  }
  return repaired.length ? { project: { ...project, tracks }, repaired } : { project, repaired };
}

/**
 * Pistes audibles selon mute et solo.
 * Un solo garde audibles les bus en aval, et un bus en solo garde audibles ses sources.
 */
export function audibleTracks(project: Project): Set<Id> {
  const { tracks } = project;
  const chain = (t: Track): Track[] => {
    const out: Track[] = [];
    let current: Track | undefined = t;
    while (current && !out.includes(current)) {
      out.push(current);
      const next: Id | 'master' = outputOf(current, tracks);
      current = next === 'master' ? undefined : tracks.find((x) => x.id === next);
    }
    return out;
  };
  const anySolo = tracks.some((t) => t.solo);
  const audible = new Set<Id>();
  for (const t of tracks) {
    if (t.mute) continue;
    if (!anySolo) { audible.add(t.id); continue; }
    const path = chain(t);
    if (path.some((x) => x.solo)) for (const x of path) if (!x.mute) audible.add(x.id);
  }
  return audible;
}
