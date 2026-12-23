import { newId } from './ids';
import { automationSpec } from './params';
import { wouldCycle } from './routing';
import {
  ANNOTATION_SCHEMA_ID, type Annotation, type AudioClip, type AutomationLane, type AutomationPoint, type Clip, type Effect,
  type Id, type MidiClip, type Note, type Project, type Ticks, type Track,
} from './schema';
import { clipEnd, clipTicks, roundSec, secondsToTicks, ticksToSeconds } from './time';

/** Opérations d'édition pures : (projet, arguments) -> nouveau projet. Aucune mutation, donc annulation gratuite. */

export const findTrack = (p: Project, id: Id): Track | undefined => p.tracks.find((t) => t.id === id);
export function findClip(p: Project, id: Id): { track: Track; clip: Clip } | undefined {
  for (const track of p.tracks) { const clip = track.clips.find((c) => c.id === id); if (clip) return { track, clip }; }
  return undefined;
}
export const sortedTracks = (p: Project): Track[] => [...p.tracks].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
export const sortedEffects = (effects: readonly Effect[]): Effect[] => [...effects].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
export const nextOrder = (items: readonly { order: number }[]): number => Math.floor(Math.max(0, ...items.map((x) => x.order))) + 1;

export function updateTrack(p: Project, id: Id, patch: Partial<Track> | ((t: Track) => Track)): Project {
  return { ...p, tracks: p.tracks.map((t) => (t.id !== id ? t : typeof patch === 'function' ? patch(t) : { ...t, ...patch })) };
}
export function updateClip<C extends Clip>(p: Project, id: Id, patch: (c: C) => Clip): Project {
  const owner = findClip(p, id)?.track.id;
  return owner ? updateTrack(p, owner, (t) => ({ ...t, clips: t.clips.map((c) => (c.id === id ? patch(c as C) : c)) })) : p;
}

/** `null` : retire l'image. */
export function setCover(p: Project, cover: string | null): Project {
  if (cover) return { ...p, cover };
  const { cover: _, ...rest } = p;
  return rest;
}

export function setLyrics(p: Project, lyrics: string): Project {
  if (lyrics) return { ...p, lyrics };
  const { lyrics: _, ...rest } = p;
  return rest;
}

export const addTrack = (p: Project, track: Track): Project => ({ ...p, tracks: [...p.tracks, track] });
export function removeTrack(p: Project, id: Id): Project {
  return {
    ...p,
    tracks: p.tracks.filter((t) => t.id !== id).map((t) => (t.output === id ? { ...t, output: 'master' } : t)),
  };
}
export function moveTrack(p: Project, id: Id, direction: -1 | 1): Project {
  const sorted = sortedTracks(p);
  const i = sorted.findIndex((t) => t.id === id);
  const j = i + direction;
  if (i < 0 || j < 0 || j >= sorted.length) return p;
  // Ne touche qu'une piste : moins de conflits qu'une renumérotation.
  const beyond = sorted[j + direction];
  const order = beyond ? (sorted[j]!.order + beyond.order) / 2 : sorted[j]!.order + direction;
  return updateTrack(p, id, { order });
}
export function setOutput(p: Project, id: Id, output: Id | 'master'): Project {
  return wouldCycle(p.tracks, id, output) ? p : updateTrack(p, id, { output });
}

export const addClip = (p: Project, trackId: Id, clip: Clip): Project =>
  updateTrack(p, trackId, (t) => ({ ...t, clips: [...t.clips, clip] }));

export function removeClips(p: Project, ids: ReadonlySet<Id>): Project {
  return { ...p, tracks: p.tracks.map((t) => (t.clips.some((c) => ids.has(c.id)) ? { ...t, clips: t.clips.filter((c) => !ids.has(c.id)) } : t)) };
}

export function moveClip(p: Project, id: Id, start: Ticks, trackId: Id): Project {
  const found = findClip(p, id);
  const target = findTrack(p, trackId);
  if (!found) return p;
  const clip = { ...found.clip, start: Math.max(0, Math.round(start)) };
  if (!target || target.id === found.track.id || target.kind !== found.track.kind) return updateClip(p, id, () => clip);
  return addClip(removeClips(p, new Set([id])), target.id, clip);
}

/** Nouvelles identités pour un clip et ses notes : une copie n'est pas la même entité. */
export function cloneClip(clip: Clip, start: Ticks): Clip {
  const { conflict: _, ...rest } = clip;
  const copy = { ...rest, id: newId('clp'), start } as Clip;
  return copy.kind === 'midi' ? { ...copy, notes: copy.notes.map((n) => ({ ...n, id: newId('n') })) } : copy;
}

export function duplicateClip(p: Project, id: Id): { project: Project; id: Id } {
  const found = findClip(p, id);
  if (!found) return { project: p, id };
  const copy = cloneClip(found.clip, clipEnd(found.clip, p.tempo.bpm));
  return { project: addClip(p, found.track.id, copy), id: copy.id };
}

export function splitClip(p: Project, id: Id, at: Ticks): Project {
  const found = findClip(p, id);
  if (!found) return p;
  const { clip, track } = found;
  const cut = Math.round(at) - clip.start;
  if (cut <= 0 || cut >= clipTicks(clip, p.tempo.bpm)) return p;
  let left: Clip, right: Clip;
  if (clip.kind === 'audio') {
    const sec = roundSec(ticksToSeconds(cut, p.tempo.bpm));
    const rest = roundSec(clip.durationSec - sec);
    if (sec < 0.001 || rest < 0.001) return p;
    left = { ...clip, durationSec: sec, fadeInSec: Math.min(clip.fadeInSec, sec), fadeOutSec: 0 };
    right = { ...clip, id: newId('clp'), start: clip.start + cut, offsetSec: roundSec(clip.offsetSec + sec), durationSec: rest, fadeInSec: 0, fadeOutSec: Math.min(clip.fadeOutSec, rest) };
  } else {
    left = { ...clip, duration: cut, notes: clip.notes.filter((n) => n.tick < cut).map((n) => ({ ...n, duration: Math.min(n.duration, cut - n.tick) })) };
    right = {
      ...clip, id: newId('clp'), start: clip.start + cut, duration: clip.duration - cut,
      notes: clip.notes.filter((n) => n.tick >= cut).map((n) => ({ ...n, tick: n.tick - cut })),
    };
  }
  return updateTrack(p, track.id, (t) => ({ ...t, clips: t.clips.flatMap((c) => (c.id === id ? [left, right] : [c])) }));
}

/** Déplace un bord du clip. Un clip audio reste dans les limites de son média. */
export function trimClip(p: Project, id: Id, edge: 'start' | 'end', at: Ticks): Project {
  const bpm = p.tempo.bpm;
  return updateClip(p, id, (clip): Clip => {
    const end = clipEnd(clip, bpm);
    if (clip.kind === 'audio') return trimAudio(clip, edge, at, end, bpm, p.assets[clip.asset]?.durationSec ?? Infinity);
    if (edge === 'end') return { ...clip, duration: Math.max(1, Math.round(at) - clip.start) };
    const start = Math.max(0, Math.min(Math.round(at), end - 1));
    const shift = start - clip.start;
    return {
      ...clip, start, duration: end - start,
      notes: clip.notes.filter((n) => n.tick + n.duration > shift).map((n) => {
        const tick = Math.max(0, n.tick - shift);
        return { ...n, tick, duration: Math.max(1, n.tick + n.duration - shift - tick) };
      }),
    };
  });
}

function trimAudio(clip: AudioClip, edge: 'start' | 'end', at: Ticks, end: Ticks, bpm: number, assetSec: number): AudioClip {
  let { start, offsetSec, durationSec } = clip;
  if (edge === 'end') {
    durationSec = ticksToSeconds(at - start, bpm);
  } else {
    const minStart = Math.max(0, Math.ceil(start - secondsToTicks(offsetSec, bpm)));
    const next = Math.max(minStart, Math.min(Math.round(at), end - 1));
    const delta = ticksToSeconds(next - start, bpm);
    start = next;
    offsetSec = Math.max(0, offsetSec + delta);
    durationSec -= delta;
  }
  durationSec = roundSec(Math.max(0.001, Math.min(durationSec, assetSec - offsetSec)));
  return {
    ...clip, start, offsetSec: roundSec(offsetSec), durationSec,
    fadeInSec: Math.min(clip.fadeInSec, durationSec), fadeOutSec: Math.min(clip.fadeOutSec, durationSec),
  };
}

export const setNotes = (p: Project, clipId: Id, notes: Note[]): Project =>
  updateClip<MidiClip>(p, clipId, (c) => ({ ...c, notes }));

export function setAutomation(p: Project, trackId: Id, lane: AutomationLane): Project {
  return updateTrack(p, trackId, (t) => ({
    ...t,
    automation: lane.points.length ? [...t.automation.filter((l) => l.id !== lane.id), lane] : t.automation.filter((l) => l.id !== lane.id),
  }));
}

export const sortedPoints = (lane: AutomationLane): AutomationPoint[] =>
  [...lane.points].sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1));

/** Valeur d'une courbe au tick donné. `points` doit être trié. */
export function valueAt(points: readonly AutomationPoint[], tick: Ticks): number | undefined {
  const first = points[0];
  if (!first) return undefined;
  if (tick <= first.tick) return first.value;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (points[mid]!.tick <= tick) lo = mid; else hi = mid - 1; }
  const a = points[lo]!, b = points[lo + 1];
  if (!b || a.curve === 'hold') return a.value;
  return a.value + ((b.value - a.value) * (tick - a.tick)) / (b.tick - a.tick);
}

/** Remplace la liste d'effets d'une piste (ou du master) et retire les courbes devenues orphelines. */
export function setEffects(p: Project, owner: Id | 'master', effects: Effect[]): Project {
  if (owner === 'master') return { ...p, master: { ...p.master, effects } };
  return updateTrack(p, owner, (t) => ({ ...t, effects, automation: t.automation.filter((l) => automationSpec(l.id, effects)) }));
}

/**
 * Résout un conflit de prises : garde le clip `keep`, ou les deux si `keep` est `null`.
 * Le clip gardé reprend la place et l'identité d'origine, sur la piste d'origine.
 */
export function resolveTake(p: Project, group: Id, keep: Id | null): Project {
  const strip = (c: Clip): Clip => { const { conflict: _, ...rest } = c; return rest as Clip; };
  const chosen = keep === null ? undefined : findClip(p, keep)?.clip;
  const tracks = p.tracks.map((t) => {
    if (!t.clips.some((c) => c.conflict?.group === group)) return t;
    return {
      ...t,
      clips: t.clips.flatMap((c): Clip[] => {
        if (c.conflict?.group !== group) return [c];
        if (!chosen) return [strip(c)];
        return c.conflict.side === 'ours' ? [{ ...strip(chosen), id: group }] : [];
      }),
    };
  });
  // La piste parallèle disparaît quand elle ne porte plus rien.
  return { ...p, tracks: tracks.filter((t) => !(t.id.endsWith('_alt') && t.clips.length === 0)) };
}

export function createAnnotation(tick: Ticks, trackId: Id | null, author: string, text: string, now = Date.now()): Annotation {
  return {
    schema: ANNOTATION_SCHEMA_ID, version: 1, id: newId('note'), tick: Math.max(0, Math.round(tick)), trackId,
    author, text, resolved: false, createdAt: now, updatedAt: now, replies: [],
  };
}
