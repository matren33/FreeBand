import type { Annotation, AssetPointer, Project } from './schema';

/**
 * Sérialisation canonique.
 * - Clés triées, indentation de 2 espaces, fin de ligne LF.
 * - Tableaux d'entités triés par `id` : déplacer un clip ne déplace pas son bloc dans le fichier.
 * - Notes, points d'automation et réponses sur UNE ligne : `git diff` montre note par note.
 * - Nombres arrondis à 6 décimales, `-0` normalisé.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const INLINE_ITEMS = new Set(['notes', 'points', 'replies']);

const byId = (a: Json, b: Json): number => {
  const x = (a as { id: string }).id;
  const y = (b as { id: string }).id;
  return x < y ? -1 : x > y ? 1 : 0;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const isEntityArray = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => isObject(x) && typeof x.id === 'string');

function canonicalNumber(n: number): number {
  if (!Number.isFinite(n)) throw new Error(`Nombre non sérialisable : ${n}`);
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

export function canonicalize(value: unknown): Json {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return canonicalNumber(value);
  if (Array.isArray(value)) {
    const items = value.map(canonicalize);
    return isEntityArray(value) ? items.sort(byId) : items;
  }
  if (isObject(value)) {
    const out: Record<string, Json> = {};
    for (const k of Object.keys(value).sort()) if (value[k] !== undefined) out[k] = canonicalize(value[k]);
    return out;
  }
  throw new Error(`Type non sérialisable : ${typeof value}`);
}

function write(v: Json, indent: string, key: string): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  const inner = indent + '  ';
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const items = v.map((x) => inner + (INLINE_ITEMS.has(key) ? JSON.stringify(x) : write(x, inner, '')));
    return `[\n${items.join(',\n')}\n${indent}]`;
  }
  const keys = Object.keys(v);
  if (!keys.length) return '{}';
  return `{\n${keys.map((k) => `${inner}${JSON.stringify(k)}: ${write(v[k]!, inner, k)}`).join(',\n')}\n${indent}}`;
}

export function canonicalStringify(value: Project | Annotation | AssetPointer): string {
  return write(canonicalize(value), '', '') + '\n';
}

/** Égalité structurelle, insensible à l'ordre des clés et des entités. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b)));
