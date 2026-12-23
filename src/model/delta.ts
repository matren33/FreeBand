import { canonicalize, isEntityArray, sameValue } from './canonical';
import type { Workspace } from './schema';
import { parseAnnotations, parseProject, ValidationError } from './validate';

/**
 * Delta structurel entre deux états. Les entités sont adressées par id (`#id`), pas par indice :
 * un delta reste lisible et petit quand un clip est ajouté au milieu d'une piste.
 */
export type DeltaOp = ['set', string[], unknown] | ['del', string[]];

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSet = (v: unknown): v is { id: string }[] => Array.isArray(v) && (v.length === 0 || isEntityArray(v));

/** Les parties communes par référence sont sautées : comparer deux états voisins coûte peu, même sur un gros projet. */
function walk(a: unknown, b: unknown, path: string[], ops: DeltaOp[]): void {
  if (a === b) return;
  if (isNode(a) && isNode(b)) {
    for (const k of Object.keys(a)) if (a[k] !== undefined && b[k] === undefined) ops.push(['del', [...path, k]]);
    for (const k of Object.keys(b)) {
      if (b[k] === undefined) continue;
      if (a[k] !== undefined) walk(a[k], b[k], [...path, k], ops);
      else ops.push(['set', [...path, k], canonicalize(b[k])]);
    }
  } else if (isSet(a) && isSet(b)) {
    const A = new Map(a.map((x) => [x.id, x])), B = new Map(b.map((x) => [x.id, x]));
    for (const id of A.keys()) if (!B.has(id)) ops.push(['del', [...path, `#${id}`]]);
    for (const [id, y] of B) {
      const x = A.get(id);
      if (x) walk(x, y, [...path, `#${id}`], ops);
      else ops.push(['set', [...path, `#${id}`], canonicalize(y)]);
    }
  } else if (!sameValue(a, b)) ops.push(['set', path, canonicalize(b)]);
}

export function diffWorkspace(base: Workspace, next: Workspace): DeltaOp[] {
  const ops: DeltaOp[] = [];
  walk(base, next, [], ops);
  return ops;
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/** Applique un delta reçu. Le résultat repasse par la validation complète. */
export function applyDelta(base: Workspace, ops: unknown): Workspace {
  if (!Array.isArray(ops)) throw new ValidationError('delta', 'liste attendue');
  const root = canonicalize(base) as Node;
  for (const op of ops) {
    if (!Array.isArray(op) || (op[0] !== 'set' && op[0] !== 'del') || !Array.isArray(op[1]) || op[1].length < 1) {
      throw new ValidationError('delta', 'opération invalide');
    }
    const path = op[1] as unknown[];
    if (path.some((s) => typeof s !== 'string' || FORBIDDEN.has(s))) throw new ValidationError('delta', 'chemin interdit');
    let node: unknown = root;
    for (const seg of path.slice(0, -1) as string[]) node = child(node, seg);
    const last = path.at(-1) as string;
    if (last.startsWith('#')) {
      if (!Array.isArray(node)) throw new ValidationError('delta', 'ensemble attendu');
      const i = node.findIndex((x) => isNode(x) && x.id === last.slice(1));
      if (op[0] === 'del') { if (i >= 0) node.splice(i, 1); }
      else if (i >= 0) node[i] = op[2];
      else node.push(op[2]);
    } else {
      if (!isNode(node)) throw new ValidationError('delta', 'objet attendu');
      if (op[0] === 'del') delete node[last];
      else node[last] = op[2];
    }
  }
  return { project: parseProject(root.project), annotations: parseAnnotations(root.annotations) };
}

function child(node: unknown, seg: string): unknown {
  const next = seg.startsWith('#') && Array.isArray(node)
    ? node.find((x) => isNode(x) && x.id === seg.slice(1))
    : isNode(node) && Object.hasOwn(node, seg) ? node[seg] : undefined;
  if (next === undefined) throw new ValidationError('delta', `chemin introuvable : ${seg.slice(0, 60)}`);
  return next;
}
