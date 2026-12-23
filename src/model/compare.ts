import { sortedTracks } from './commands';
import { sameValue } from './canonical';
import { mergeWorkspaces, pruneAssets, type Conflict } from './merge';
import { EFFECT_LABELS } from './params';
import { repairRouting } from './routing';
import type { Clip, Project, Track, Workspace } from './schema';

/** `both` : fusion des deux. Les autres choix prennent une version entière. */
export type Choice = 'both' | 'mine' | 'room';

export interface Row {
  key: string;
  name: string;
  /** Changements de chaque côté, en phrases courtes. Vide : ce côté n'a rien changé. */
  mine: string[];
  room: string[];
}

export const SETTINGS_KEY = 'settings';
export const COMMENTS_KEY = 'comments';

const count = (n: number, one: string, many: string): string => `${n} ${n > 1 ? many : one}`;
const db = (v: number): string => `${v.toFixed(1).replace('.', ',')} dB`;

function describeClips(before: readonly Clip[], after: readonly Clip[]): string[] {
  const A = new Map(before.map((c) => [c.id, c])), B = new Map(after.map((c) => [c.id, c]));
  const added = after.filter((c) => !A.has(c.id)), removed = before.filter((c) => !B.has(c.id));
  const out: string[] = [];
  const names = (list: readonly Clip[]) => (list.length === 1 && list[0]!.name ? ` (${list[0]!.name})` : '');
  if (added.length) out.push(count(added.length, 'clip ajouté', 'clips ajoutés') + names(added));
  if (removed.length) out.push(count(removed.length, 'clip supprimé', 'clips supprimés') + names(removed));
  let moved = 0, notes = 0, edited = 0;
  for (const b of after) {
    const a = A.get(b.id);
    if (!a || a === b || sameValue(a, b)) continue;
    if (a.start !== b.start) moved++;
    if (a.kind === 'midi' && b.kind === 'midi') {
      const old = new Map(a.notes.map((n) => [n.id, n]));
      const kept = b.notes.filter((n) => old.has(n.id));
      notes += b.notes.length - kept.length + (a.notes.length - kept.length) + kept.filter((n) => !sameValue(old.get(n.id), n)).length;
      if (!sameValue({ ...a, start: 0, notes: 0 }, { ...b, start: 0, notes: 0 })) edited++;
    } else if (!sameValue({ ...a, start: 0 }, { ...b, start: 0 })) edited++;
  }
  if (moved) out.push(count(moved, 'clip déplacé', 'clips déplacés'));
  if (notes) out.push(count(notes, 'note modifiée', 'notes modifiées'));
  if (edited) out.push(count(edited, 'clip retouché', 'clips retouchés'));
  return out;
}

function describeTrack(a: Track | undefined, b: Track | undefined): string[] {
  if (a === b || sameValue(a, b)) return [];
  if (!a) return [`piste ajoutée, ${count(b!.clips.length, 'clip', 'clips')}`];
  if (!b) return ['piste supprimée'];
  const out = describeClips(a.clips, b.clips);
  if (a.name !== b.name) out.push(`renommée « ${b.name} »`);
  if (a.volumeDb !== b.volumeDb) out.push(`volume ${db(b.volumeDb)}`);
  if (a.pan !== b.pan) out.push('panoramique changé');
  if (a.mute !== b.mute) out.push(b.mute ? 'rendue muette' : 'son rétabli');
  if (a.solo !== b.solo) out.push(b.solo ? 'isolée' : 'plus isolée');
  if (!sameValue(a.instrument, b.instrument)) out.push('son de l\'instrument changé');
  if (!sameValue(a.effects, b.effects)) {
    const fresh = b.effects.filter((e) => !a.effects.some((x) => x.id === e.id));
    out.push(fresh.length ? `effet ajouté : ${fresh.map((e) => EFFECT_LABELS[e.type]).join(', ')}` : 'effets changés');
  }
  if (!sameValue(a.automation, b.automation)) out.push('automation changée');
  if (!out.length) out.push('réglages changés');
  return out;
}

function describeSettings(a: Project, b: Project): string[] {
  const out: string[] = [];
  if (a.name !== b.name) out.push(`titre « ${b.name} »`);
  if (!sameValue(a.tempo, b.tempo)) out.push(`tempo ${String(b.tempo.bpm).replace('.', ',')}, ${b.tempo.numerator}/${b.tempo.denominator}`);
  if (!sameValue(a.master, b.master)) out.push('master changé');
  if (a.cover !== b.cover) out.push(b.cover ? 'image changée' : 'image retirée');
  if (a.lyrics !== b.lyrics) out.push(b.lyrics ? 'paroles changées' : 'paroles effacées');
  return out;
}

/** Écarts entre deux versions, piste par piste. Sans base commune, chaque version est décrite par rapport à l'autre. */
export function compareWorkspaces(base: Workspace | null, mine: Workspace, room: Workspace): Row[] {
  const M = mine.project, R = room.project;
  const fromMine = base?.project ?? R, fromRoom = base?.project ?? M;
  const find = (p: Project, id: string) => p.tracks.find((t) => t.id === id);
  const rows: Row[] = [];
  const add = (key: string, name: string, a: string[], b: string[], equal: boolean) => { if (!equal && (a.length || b.length)) rows.push({ key, name, mine: a, room: b }); };
  add(SETTINGS_KEY, 'Morceau', describeSettings(fromMine, M), describeSettings(fromRoom, R), sameValue([M.name, M.tempo, M.master, M.cover ?? '', M.lyrics ?? ''], [R.name, R.tempo, R.master, R.cover ?? '', R.lyrics ?? '']));
  const seen = new Set<string>();
  for (const t of [...sortedTracks(R), ...sortedTracks(M)]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const m = find(M, t.id), r = find(R, t.id);
    add(t.id, t.name, describeTrack(find(fromMine, t.id), m), describeTrack(find(fromRoom, t.id), r), sameValue(m, r));
  }
  const news = (a: Workspace, b: Workspace) => Object.values(b.annotations).filter((x) => !sameValue(a.annotations[x.id], x)).length;
  const c1 = news(base ?? room, mine), c2 = news(base ?? mine, room);
  add(COMMENTS_KEY, 'Commentaires', c1 ? [count(c1, 'commentaire', 'commentaires')] : [], c2 ? [count(c2, 'commentaire', 'commentaires')] : [], sameValue(mine.annotations, room.annotations));
  return rows;
}

/** Raccorde les deux versions selon les choix faits ligne par ligne. */
export function resolveWorkspaces(base: Workspace | null, mine: Workspace, room: Workspace, choices: Readonly<Record<string, Choice>>): { workspace: Workspace; conflicts: Conflict[] } {
  const merged = mergeWorkspaces(base, mine, room);
  let project = merged.workspace.project;
  let { conflicts } = merged;
  for (const [key, choice] of Object.entries(choices)) {
    if (choice === 'both') continue;
    const from = (choice === 'mine' ? mine : room).project;
    if (key === SETTINGS_KEY) { const { cover: _c, lyrics: _l, ...rest } = project; project = { ...rest, name: from.name, tempo: from.tempo, master: from.master, ...(from.cover ? { cover: from.cover } : {}), ...(from.lyrics ? { lyrics: from.lyrics } : {}) }; conflicts = conflicts.filter((c) => !/^(project|master)/.test(c.path)); continue; }
    if (key === COMMENTS_KEY) continue;
    const kept = from.tracks.find((t) => t.id === key);
    // La piste parallèle née du conflit n'a plus lieu d'être, sauf si elle existait déjà.
    const alt = `${key}_alt`, before = from.tracks.find((t) => t.id === alt);
    project = { ...project, tracks: [...project.tracks.filter((t) => t.id !== key && t.id !== alt), ...(kept ? [kept] : []), ...(before ? [before] : [])] };
    conflicts = conflicts.filter((c) => c.path !== `tracks.${key}` && !c.path.startsWith(`tracks.${key}.`));
  }
  project = pruneAssets(repairRouting({ ...project, assets: { ...room.project.assets, ...mine.project.assets } }).project);
  return { workspace: { project, annotations: merged.workspace.annotations }, conflicts };
}
