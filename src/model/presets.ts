import builtin from './presets.json';
import { createEffect } from './factory';
import type { Effect } from './schema';
import { sortedEffects } from './commands';
import { cleanText, parseEffect, ValidationError } from './validate';

export const PRESET_SCHEMA_ID = 'freeband/effect-preset';

export interface Preset { name: string; effects: { type: Effect['type']; params: Record<string, number> }[] }

export const BUILTIN_PRESETS = builtin as unknown as Preset[];

/** Nouveaux ids à chaque chargement : le même preset peut servir sur deux pistes. */
export const presetToChain = (p: Preset): Effect[] => p.effects.map((e, i) => createEffect(e.type, i + 1, e.params));

export function chainToPresetJson(name: string, effects: readonly Effect[]): string {
  const list = sortedEffects(effects).map(({ type, params }) => ({ type, params }));
  return JSON.stringify({ schema: PRESET_SCHEMA_ID, version: 1, name, effects: list }, null, 2) + '\n';
}

export function parsePreset(v: unknown): Preset {
  const o = v as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || o.schema !== PRESET_SCHEMA_ID || o.version !== 1 || !Array.isArray(o.effects) || o.effects.length > 32) {
    throw new ValidationError('preset', 'ce fichier n\'est pas un preset FreeBand');
  }
  const effects = o.effects.map((e, i) => parseEffect({ ...(e as object), id: `fx${i}` }, `preset.effects[${i}]`));
  return { name: cleanText(o.name, 80) || 'Preset', effects: effects.map(({ type, params }) => ({ type, params })) };
}
