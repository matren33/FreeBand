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

export const workletUrl = (name: string): string => `${import.meta.env.BASE_URL}worklets/${name}.js`;
