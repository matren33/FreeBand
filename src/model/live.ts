import { diffWorkspace, type DeltaOp } from './delta';
import type { Workspace } from './schema';
import { parseAnnotations, parseProject } from './validate';

/**
 * Édition à plusieurs. Une personne du salon (l'hôte) range toutes les modifications dans un ordre unique ;
 * chacun applique la même suite au même état de départ, donc tout le monde arrive au même résultat.
 */

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** Reprend les objets de `prev` partout où `next` est égal. Le moteur audio ne relance alors que les pistes touchées. */
export function share<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    const byId = new Map(prev.flatMap((x) => (isNode(x) && typeof x.id === 'string' ? [[x.id, x] as const] : [])));
    const out = next.map((x: unknown, i) => share(isNode(x) && typeof x.id === 'string' ? byId.get(x.id) : prev[i], x));
    return (out.length === prev.length && out.every((x, i) => x === prev[i]) ? prev : out) as T;
  }
  if (isNode(prev) && isNode(next)) {
    const keys = Object.keys(next).filter((k) => next[k] !== undefined);
    const out: Node = {};
    let same = keys.length === Object.keys(prev).filter((k) => prev[k] !== undefined).length;
    for (const k of keys) { out[k] = share(prev[k], next[k]); if (out[k] !== prev[k]) same = false; }
    return (same ? prev : out) as T;
  }
  return next;
}

/** Copie le long du chemin seulement. Renvoie `node` tel quel si le chemin n'existe plus. */
function write(node: unknown, path: readonly string[], op: DeltaOp): unknown {
  const [seg, ...rest] = path as [string, ...string[]];
  if (FORBIDDEN.has(seg)) return node;
  if (seg.startsWith('#')) {
    if (!Array.isArray(node)) return node;
    const i = node.findIndex((x) => isNode(x) && x.id === seg.slice(1));
    if (rest.length) return i < 0 ? node : node.map((x, j) => (j === i ? write(x, rest, op) : x));
    if (op[0] === 'del') return i < 0 ? node : node.filter((_, j) => j !== i);
    return i < 0 ? [...node, op[2]] : node.map((x, j) => (j === i ? op[2] : x));
  }
  if (!isNode(node)) return node;
  if (rest.length) return Object.hasOwn(node, seg) ? { ...node, [seg]: write(node[seg], rest, op) } : node;
  if (op[0] === 'set') return { ...node, [seg]: op[2] };
  const { [seg]: _, ...others } = node;
  return others;
}

/** Un clip déplacé en même temps vers deux pistes n'existe qu'une fois : le dernier déplacement gagne. */
function claimClip(root: unknown, path: readonly string[]): unknown {
  if (path.length !== 5 || path[1] !== 'tracks' || path[3] !== 'clips' || !isNode(root) || !isNode(root.project) || !Array.isArray(root.project.tracks)) return root;
  const [, , track, , clip] = path as [string, string, string, string, string];
  const tracks = root.project.tracks.map((t: unknown) => {
    if (!isNode(t) || `#${String(t.id)}` === track || !Array.isArray(t.clips) || !t.clips.some((c: unknown) => isNode(c) && `#${String(c.id)}` === clip)) return t;
    return { ...t, clips: t.clips.filter((c: unknown) => !(isNode(c) && `#${String(c.id)}` === clip)) };
  });
  return { ...root, project: { ...root.project, tracks } };
}

export const isOps = (v: unknown): v is DeltaOp[] => Array.isArray(v) && v.every((op) =>
  Array.isArray(op) && (op[0] === 'set' || op[0] === 'del') && Array.isArray(op[1]) && op[1].length > 0 && op[1].length < 16 && op[1].every((s: unknown) => typeof s === 'string'));

/**
 * Applique des modifications venues d'ailleurs, sur un état qui a pu changer entre-temps.
 * Une cible supprimée est sautée. Le résultat repasse par la validation complète : `ValidationError` si elle échoue.
 */
export function applyLive(base: Workspace, ops: readonly DeltaOp[]): Workspace {
  let root: unknown = base;
  for (const op of ops) {
    const [kind, path] = op;
    // L'identité du projet est fixe. Une fiche de média reste : un autre peut s'en servir au même moment.
    if (path[0] === 'project' && (path.length === 1 || path[1] === 'id' || (kind === 'del' && path[1] === 'assets'))) continue;
    if (kind === 'set') root = claimClip(root, path);
    root = write(root, path, op);
  }
  if (root === base) return base;
  const next = root as Workspace;
  return share(base, { project: parseProject(next.project), annotations: parseAnnotations(next.annotations) });
}

export interface Edit { n: number; ops: DeltaOp[] }

/**
 * Copie d'un membre : l'état ordonné par l'hôte, plus ses modifications qui n'ont pas encore reçu de numéro.
 * Ce qui est affiché vaut toujours `server` + `pending`, sauf la boucle de lecture : chacun garde la sienne.
 */
export class Replica {
  view: Workspace;
  private pending: Edit[] = [];
  private n = 0;
  constructor(public server: Workspace, view = server) { this.view = view; }

  get settled(): boolean { return this.pending.length === 0; }

  /** Modification locale. `null` si rien n'a changé depuis le dernier appel. */
  commit(next: Workspace): Edit | null {
    const ops = diffWorkspace(this.view, next).filter(([, path]) => path[1] !== 'loop');
    this.view = next;
    if (!ops.length) return null;
    const edit = { n: ++this.n, ops };
    this.pending.push(edit);
    return edit;
  }

  /** Modification ordonnée par l'hôte. `mine` : numéro local, quand elle vient d'ici. */
  receive(ops: readonly DeltaOp[], mine: number | null): Workspace {
    this.server = applyLive(this.server, ops);
    if (mine !== null) this.pending = this.pending.filter((e) => e.n > mine);
    return this.rebase();
  }
  /** État complet reçu après une divergence. */
  reset(server: Workspace): Workspace { this.server = server; return this.rebase(); }

  private rebase(): Workspace {
    let next = this.server;
    for (const e of [...this.pending]) {
      // Impossible à appliquer ici : elle le sera aussi chez l'hôte, qui l'écartera.
      try { next = applyLive(next, e.ops); } catch { /* écartée */ }
    }
    return (this.view = share(this.view, { ...next, project: { ...next.project, loop: this.view.project.loop } }));
  }
}

/** Annule ou rétablit SA modification `from` → `to` sur l'état actuel, sans toucher au travail des autres. */
export function revert(current: Workspace, from: Workspace, to: Workspace): Workspace {
  return current === from ? to : applyLive(current, diffWorkspace(from, to));
}
