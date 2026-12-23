import { canonicalStringify, sameValue } from './canonical';
import { repairRouting } from './routing';
import { LIMITS } from './validate';
import type {
  Annotation, AudioClip, AutomationLane, Clip, Effect, Instrument, MidiClip, Note, Project, Track, Workspace,
} from './schema';

/**
 * Fusion à trois voies, par entité et non par ligne.
 *
 * Règles :
 * 1. Un seul côté a changé : ce changement passe.
 * 2. Réglage (volume, tempo, nom…) changé des deux côtés : `ours` reste, le conflit est signalé.
 * 3. Contenu musical (média, position, découpe, même note) changé des deux côtés :
 *    AUCUNE prise n'est perdue. `ours` reste en place, `theirs` va sur une piste parallèle muette.
 * 4. Suppression contre modification : la version modifiée survit.
 * 5. Sans base commune, tout écart est un conflit et la règle 3 protège les prises.
 */

export interface Conflict {
  kind: 'value' | 'take' | 'deleted' | 'routing';
  path: string;
  message: string;
}

export interface MergeResult {
  workspace: Workspace;
  conflicts: Conflict[];
}

type Entity = { id: string };
type Report = (c: Conflict) => void;

const byId = <T extends Entity>(items: readonly T[] | undefined): Map<string, T> => new Map((items ?? []).map((x) => [x.id, x]));

/** Condensé court et synchrone, pour des identifiants dérivés déterministes. */
function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function field<T>(b: T | undefined, o: T, t: T, onConflict: () => void): T {
  if (sameValue(o, t) || sameValue(b, t)) return o;
  if (sameValue(b, o)) return t;
  onConflict();
  return o;
}

function mergeFields<T extends object>(b: T | undefined, o: T, t: T, keys: readonly (keyof T)[], path: string, report: Report): T {
  const out = { ...o };
  for (const k of keys) {
    const v = field(b?.[k], o[k], t[k], () => report({
      kind: 'value', path: `${path}.${String(k)}`,
      message: `${String(k)} : ${brief(o[k])} gardé, ${brief(t[k])} écarté`,
    }));
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

const brief = (v: unknown): string => {
  const s = typeof v === 'string' ? `« ${v} »` : JSON.stringify(v) ?? 'absent';
  return s.length > 48 ? `${s.slice(0, 47)}…` : s;
};

/** Fusion d'un ensemble d'entités : ajouts des deux côtés, suppressions propagées si l'autre côté n'a rien changé. */
function mergeSet<T extends Entity>(
  b: readonly T[] | undefined, o: readonly T[], t: readonly T[], path: string, report: Report,
  mergeOne: (b: T | undefined, o: T, t: T) => T,
): T[] {
  const B = byId(b), O = byId(o), T_ = byId(t);
  const out: T[] = [];
  for (const id of [...new Set([...O.keys(), ...T_.keys()])].sort()) {
    const x = B.get(id), y = O.get(id), z = T_.get(id);
    if (y && z) out.push(mergeOne(x, y, z));
    else {
      const kept = (y ?? z)!;
      if (x) {
        if (sameValue(x, kept)) continue;
        report({ kind: 'deleted', path: `${path}.${id}`, message: `${label(kept)} : supprimé d'un côté, modifié de l'autre. Version modifiée gardée.` });
      }
      out.push(kept);
    }
  }
  return out;
}

const label = (e: Entity): string => ('name' in e && typeof e.name === 'string' && e.name ? e.name : e.id);

function mergeParams(b: Record<string, number> | undefined, o: Record<string, number>, t: Record<string, number>, path: string, report: Report) {
  return mergeFields(b, o, t, [...new Set([...Object.keys(o), ...Object.keys(t)])], path, report);
}

const mergeEffects = (b: Effect[] | undefined, o: Effect[], t: Effect[], path: string, report: Report): Effect[] =>
  mergeSet(b, o, t, path, report, (x, y, z) => {
    const p = `${path}.${y.id}`;
    if (y.type !== z.type) return field(x, y, z, () => report({ kind: 'value', path: p, message: 'type d\'effet différent, version locale gardée' }));
    return { ...mergeFields(x, y, z, ['enabled', 'order'], p, report), params: mergeParams(x?.params, y.params, z.params, p, report) };
  });

const mergeLanes = (b: AutomationLane[] | undefined, o: AutomationLane[], t: AutomationLane[], path: string, report: Report): AutomationLane[] =>
  mergeSet(b, o, t, path, report, (x, y, z) => ({
    ...mergeFields(x, y, z, ['enabled'], `${path}.${y.id}`, report),
    points: mergeSet(x?.points, y.points, z.points, `${path}.${y.id}`, report,
      (p, q, r) => mergeFields(p, q, r, ['tick', 'value', 'curve'], `${path}.${y.id}.${q.id}`, report)),
  }));

function mergeInstrument(b: Instrument | undefined, o: Instrument | undefined, t: Instrument | undefined, path: string, report: Report): Instrument | undefined {
  if (o && t && o.type === t.type) {
    return { type: o.type, params: mergeParams(b?.type === o.type ? b.params : undefined, o.params, t.params, path, report) };
  }
  return field(b, o, t, () => report({ kind: 'value', path, message: 'instrument différent, version locale gardée' }));
}

/** Résultat `null` : le contenu musical diverge, il faut garder les deux prises. */
function mergeClip(b: Clip | undefined, o: Clip, t: Clip, path: string, report: Report): Clip | null {
  if (sameValue(o, t)) return o;
  if (o.kind !== t.kind) return sameValue(b, o) ? t : sameValue(b, t) ? o : null;
  let clash = false;
  const content = () => { clash = true; };
  const pending: Conflict[] = [];
  const soft: Report = (c) => { pending.push(c); };
  let merged: Clip;
  if (o.kind === 'audio') {
    const x = b?.kind === 'audio' ? b : undefined, z = t as AudioClip;
    merged = {
      ...mergeFields<AudioClip>(x, o, z, ['name', 'muted', 'gainDb', 'fadeInSec', 'fadeOutSec', 'conflict'], path, soft),
      asset: field(x?.asset, o.asset, z.asset, content),
      start: field(x?.start, o.start, z.start, content),
      offsetSec: field(x?.offsetSec, o.offsetSec, z.offsetSec, content),
      durationSec: field(x?.durationSec, o.durationSec, z.durationSec, content),
    };
    merged.fadeInSec = Math.min(merged.fadeInSec, merged.durationSec);
    merged.fadeOutSec = Math.min(merged.fadeOutSec, merged.durationSec);
  } else {
    const x = b?.kind === 'midi' ? b : undefined, z = t as MidiClip;
    merged = {
      ...mergeFields<MidiClip>(x, o, z, ['name', 'muted', 'conflict'], path, soft),
      start: field(x?.start, o.start, z.start, content),
      // Deux allongements concurrents ne perdent rien : la plus grande durée gagne.
      duration: sameValue(x?.duration, o.duration) ? z.duration : sameValue(x?.duration, z.duration) ? o.duration : Math.max(o.duration, z.duration),
      notes: mergeSet<Note>(x?.notes, o.notes, z.notes, path, soft, (p, q, r) => field(p, q, r, content)),
    };
  }
  if (clash) return null;
  pending.forEach(report);
  return merged;
}

function mergeTrack(b: Track | undefined, o: Track, t: Track, report: Report): { track: Track; takes: Clip[] } {
  const path = `tracks.${o.id}`;
  const takes: Clip[] = [];
  const clips = mergeSet<Clip>(b?.clips, o.clips, t.clips, `${path}.clips`, report, (x, y, z) => {
    const merged = mergeClip(x, y, z, `${path}.clips.${y.id}`, report);
    if (merged) return merged;
    takes.push({ ...z, id: `${z.id}_${fnv(JSON.stringify(z))}`, conflict: { group: y.id, side: 'theirs' } });
    report({ kind: 'take', path: `${path}.clips.${y.id}`, message: `${label(y)} : deux versions gardées, la leur sur une piste parallèle muette` });
    return { ...y, conflict: { group: y.id, side: 'ours' } };
  });
  const track: Track = {
    ...mergeFields(b, o, t, ['name', 'order', 'color', 'volumeDb', 'pan', 'mute', 'solo', 'output'], path, report),
    effects: mergeEffects(b?.effects, o.effects, t.effects, `${path}.effects`, report),
    automation: mergeLanes(b?.automation, o.automation, t.automation, `${path}.automation`, report),
    clips,
  };
  const instrument = mergeInstrument(b?.instrument, o.instrument, t.instrument, `${path}.instrument`, report);
  if (instrument) track.instrument = instrument;
  return { track, takes };
}

/** Retire de la table les médias qu'aucun clip n'utilise. */
export function pruneAssets(project: Project): Project {
  const used = new Set(project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'audio' ? [c.asset] : []))));
  const kept = Object.entries(project.assets).filter(([sha]) => used.has(sha));
  return kept.length === Object.keys(project.assets).length ? project : { ...project, assets: Object.fromEntries(kept) };
}

/** Paroles changées des deux côtés : les deux textes restent, dans le même ordre chez les deux pairs. */
function mergeLyrics(b: string, o: string, t: string, report: Report): string {
  if (o === t || t === b) return o;
  if (o === b) return t;
  if (o.includes(t)) return o;
  if (t.includes(o)) return t;
  report({ kind: 'value', path: 'project.lyrics', message: 'paroles changées des deux côtés : les deux textes sont gardés, l\'un sous l\'autre' });
  return [o, t].sort().join('\n\n').slice(0, LIMITS.lyrics);
}

export function mergeProjects(base: Project | null, ours: Project, theirs: Project): { project: Project; conflicts: Conflict[] } {
  const conflicts: Conflict[] = [];
  const report: Report = (c) => conflicts.push(c);
  const b = base ?? undefined;
  const alternates: Track[] = [];

  const tracks = mergeSet<Track>(b?.tracks, ours.tracks, theirs.tracks, 'tracks', report, (x, y, z) => {
    const { track, takes } = mergeTrack(x, y, z, report);
    if (takes.length) {
      alternates.push({
        ...track, id: `${track.id}_alt`, name: `${track.name} (autre prise)`, order: track.order + 0.01,
        mute: true, solo: false, clips: takes,
      });
    }
    return track;
  });
  for (const alt of alternates) {
    const existing = tracks.find((t) => t.id === alt.id);
    if (!existing) tracks.push(alt);
    else {
      const known = new Set(existing.clips.map((c) => c.id));
      existing.clips = [...existing.clips, ...alt.clips.filter((c) => !known.has(c.id))];
    }
  }

  const master = {
    ...mergeFields(b?.master, ours.master, theirs.master, ['volumeDb', 'limiter'], 'master', report),
    effects: mergeEffects(b?.master.effects, ours.master.effects, theirs.master.effects, 'master.effects', report),
  };
  let project: Project = {
    ...mergeFields(b, ours, theirs, ['name', 'tempo'], 'project', report),
    // La boucle est un réglage de travail : pas de conflit à signaler.
    loop: field(b?.loop, ours.loop, theirs.loop, () => undefined),
    tracks, master,
    assets: { ...theirs.assets, ...ours.assets },
  };
  const cover = field(b?.cover, ours.cover, theirs.cover, () => report({ kind: 'value', path: 'project.cover', message: 'image du projet différente, version locale gardée' }));
  if (cover) project.cover = cover; else delete project.cover;
  const lyrics = mergeLyrics(b?.lyrics ?? '', ours.lyrics ?? '', theirs.lyrics ?? '', report);
  if (lyrics) project.lyrics = lyrics; else delete project.lyrics;
  // Personne ne disparaît de la liste : les fiches s'additionnent.
  const people = byId([...(theirs.people ?? []), ...(ours.people ?? [])]);
  for (const t of theirs.people ?? []) {
    const o = people.get(t.id)!, b0 = b?.people?.find((x) => x.id === t.id);
    people.set(t.id, { id: t.id, name: field(b0?.name, o.name, t.name, () => undefined), tracks: [...new Set([...o.tracks, ...t.tracks])].sort() });
  }
  if (people.size) project.people = [...people.values()].slice(0, LIMITS.people); else delete project.people;
  const routing = repairRouting(project);
  project = routing.project;
  for (const id of routing.repaired) report({ kind: 'routing', path: `tracks.${id}.output`, message: 'bus de destination absent ou en boucle : piste renvoyée au master' });
  return { project: pruneAssets(project), conflicts };
}

function mergeAnnotation(b: Annotation | undefined, o: Annotation, t: Annotation): Annotation {
  if (sameValue(b, o)) return t;
  if (sameValue(b, t)) return o;
  // Date la plus récente, puis ordre canonique : les deux pairs choisissent la même version.
  const theirsWins = t.updatedAt > o.updatedAt || (t.updatedAt === o.updatedAt && canonicalStringify(t) > canonicalStringify(o));
  return { ...(theirsWins ? t : o), replies: mergeSet(b?.replies, o.replies, t.replies, '', () => undefined, (_, y) => y) };
}

export function mergeAnnotations(
  base: Record<string, Annotation> | null, ours: Record<string, Annotation>, theirs: Record<string, Annotation>,
): Record<string, Annotation> {
  const merged = mergeSet(base ? Object.values(base) : undefined, Object.values(ours), Object.values(theirs), 'annotations', () => undefined, mergeAnnotation);
  return Object.fromEntries(merged.map((a) => [a.id, a]));
}

export function mergeWorkspaces(base: Workspace | null, ours: Workspace, theirs: Workspace): MergeResult {
  const { project, conflicts } = mergeProjects(base?.project ?? null, ours.project, theirs.project);
  return { workspace: { project, annotations: mergeAnnotations(base?.annotations ?? null, ours.annotations, theirs.annotations) }, conflicts };
}
