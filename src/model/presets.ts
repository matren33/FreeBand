import builtin from './presets.json';
import { createEffect } from './factory';
import type { Effect } from './schema';
import { sortedEffects } from './commands';
import { cleanText, parseEffect, ValidationError } from './validate';

export const PRESET_SCHEMA_ID = 'freeband/effect-preset';

export const PACK_SCHEMA_ID = 'freeband/effect-presets';
const MAX_PRESETS = 500;

/** `enabled: false` : effet gardé dans la chaîne, mais contourné. */
export interface Preset { name: string; group?: string; effects: { type: Effect['type']; params: Record<string, number>; enabled?: boolean }[] }

export const BUILTIN_PRESETS = builtin as unknown as Preset[];

/** Nouveaux ids à chaque chargement : le même preset peut servir sur deux pistes. */
export const presetToChain = (p: Preset): Effect[] => p.effects.map((e, i) => ({ ...createEffect(e.type, i + 1, e.params), enabled: e.enabled !== false }));
export const presetOf = (name: string, effects: readonly Effect[]): Preset => ({
  name: cleanText(name, 80) || 'Preset', effects: sortedEffects(effects).map(({ type, params, enabled }) => ({ type, params, ...(enabled ? {} : { enabled }) })),
});

export function chainToPresetJson(name: string, effects: readonly Effect[]): string {
  return presetsToJson([presetOf(name, effects)]);
}
/** Un seul preset garde l'ancienne forme, relue par toutes les versions. */
export function presetsToJson(list: readonly Preset[]): string {
  const [only] = list, body = ({ name, effects }: Preset) => ({ name, effects });
  return JSON.stringify(list.length === 1 && only ? { schema: PRESET_SCHEMA_ID, version: 1, ...body(only) } : { schema: PACK_SCHEMA_ID, version: 1, presets: list.map(body) }, null, 2) + '\n';
}
export function parsePresets(v: unknown): Preset[] {
  const o = v as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || o.schema !== PACK_SCHEMA_ID) return [parsePreset(v)];
  if (o.version !== 1 || !Array.isArray(o.presets) || o.presets.length > MAX_PRESETS) throw new ValidationError('presets', 'ce fichier n\'est pas une liste de presets FreeBand');
  return o.presets.map((p) => parsePreset({ ...(p as object), schema: PRESET_SCHEMA_ID, version: 1 }));
}
/** Même nom : le nouveau remplace l'ancien. */
export function addPresets(list: readonly Preset[], added: readonly Preset[]): Preset[] {
  const all = new Map([...list, ...added].map((p) => [p.name, p]));
  if (all.size > MAX_PRESETS) throw new Error(`${MAX_PRESETS} presets au plus. Effacez-en avant d'en ajouter.`);
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

export function parsePreset(v: unknown): Preset {
  const o = v as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || o.schema !== PRESET_SCHEMA_ID || o.version !== 1 || !Array.isArray(o.effects) || o.effects.length > 32) {
    throw new ValidationError('preset', 'ce fichier n\'est pas un preset FreeBand');
  }
  const effects = o.effects.map((e, i) => parseEffect({ ...(e as object), id: `fx${i}` }, `preset.effects[${i}]`));
  return { name: cleanText(o.name, 80) || 'Preset', effects: effects.map(({ type, params, enabled }) => ({ type, params, ...(enabled ? {} : { enabled }) })) };
}
