import type { Id, Person, Project, Track, Workspace } from './schema';

/** Qui a participé à la musique : une fiche par personne, avec les pistes qu'elle a modifiées. */

type Self = Pick<Person, 'id' | 'name'>;

/** Écouter une piste seule ou la couper n'est pas y travailler. */
const LISTENING: ReadonlySet<string> = new Set<keyof Track>(['mute', 'solo']);
/** Boucle : réglage personnel. Médias et fiches : conséquences d'un autre changement. */
const ASIDE: ReadonlySet<string> = new Set<keyof Project>(['loop', 'assets', 'people', 'tracks']);

const differs = <T extends object>(a: T, b: T, aside: ReadonlySet<string>): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => !aside.has(k) && a[k as keyof T] !== b[k as keyof T]);

/** Ajoute la personne, ou complète sa fiche. Rien ne change si elle est déjà à jour. */
export function enroll(ws: Workspace, self: Self, tracks: readonly Id[] = []): Workspace {
  const people = ws.project.people ?? [], old = people.find((p) => p.id === self.id);
  if (!self.id || (old && old.name === self.name && tracks.every((t) => old.tracks.includes(t)))) return ws;
  const alive = new Set(ws.project.tracks.map((t) => t.id));
  const next: Person = { ...self, tracks: [...new Set([...(old?.tracks ?? []), ...tracks])].filter((t) => alive.has(t)).sort() };
  return { ...ws, project: { ...ws.project, people: old ? people.map((p) => (p === old ? next : p)) : [...people, next] } };
}

/** Inscrit l'auteur du passage de `before` à `after`. */
export function credit(before: Workspace, after: Workspace, self: Self): Workspace {
  const A = before.project, B = after.project;
  const old = new Map(A.tracks.map((t) => [t.id, t]));
  const touched = A.tracks === B.tracks ? [] : B.tracks.filter((t) => { const o = old.get(t.id); return !o || (o !== t && differs(o, t, LISTENING)); }).map((t) => t.id);
  const worked = touched.length > 0 || B.tracks.length < A.tracks.length || before.annotations !== after.annotations || differs(A, B, ASIDE);
  return worked ? enroll(after, self, touched) : after;
}

export const tracksOf = (p: Person, project: Project): Track[] => project.tracks.filter((t) => p.tracks.includes(t.id)).sort((a, b) => a.order - b.order);
