export const dbToGain = (db: number): number => (db <= -60 ? 0 : 10 ** (db / 20));
export const gainToDb = (g: number): number => (g <= 0 ? -Infinity : 20 * Math.log10(g));

/** Générateur pseudo-aléatoire à graine : deux rendus du même projet donnent le même son. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Débranche les nœuds d'une voix finie. En direct seulement : hors ligne, `onended` arrive sur le fil principal
 * à un moment imprévisible par rapport au rendu, et deux exports du même projet différeraient.
 */
export function onVoiceEnd(ctx: BaseAudioContext, source: AudioScheduledSourceNode, cleanup: () => void): void {
  if (ctx instanceof AudioContext) source.onended = cleanup;
}

const retired = new WeakMap<BaseAudioContext, { at: number; cleanup: () => void }[]>();
/** Hors ligne : note l'instant où une voix sera muette. `sweepVoices` la débranche à un temps fixe du rendu, donc toujours le même. */
export function retireVoice(ctx: BaseAudioContext, at: number, cleanup: () => void): void {
  if (ctx instanceof AudioContext) return;
  let list = retired.get(ctx);
  if (!list) retired.set(ctx, (list = []));
  list.push({ at, cleanup });
}
export function sweepVoices(ctx: BaseAudioContext, now: number): void {
  const list = retired.get(ctx);
  if (!list) return;
  // Un dixième de seconde de marge : les filtres finissent de résonner.
  retired.set(ctx, list.filter((v) => { if (v.at + 0.1 > now) return true; v.cleanup(); return false; }));
}

export const toPcm16 = (x: Float32Array): Int16Array => Int16Array.from(x, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767));

export const workletUrl = (name: string): string => `${import.meta.env.BASE_URL}worklets/${name}.js`;
