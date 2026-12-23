/** Aperçu de forme d'onde : minimum et maximum par bloc, pour dessiner sans relire tout le média. */
export interface Peaks { perSecond: number; min: Int8Array; max: Int8Array }

const BLOCK = 256;

export function computePeaks(buffer: AudioBuffer): Peaks {
  const count = Math.ceil(buffer.length / BLOCK);
  const min = new Int8Array(count), max = new Int8Array(count);
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
  for (let b = 0; b < count; b++) {
    let lo = 0, hi = 0;
    for (const ch of channels) {
      for (let i = b * BLOCK, end = Math.min(buffer.length, i + BLOCK); i < end; i++) {
        const x = ch[i]!;
        if (x < lo) lo = x; else if (x > hi) hi = x;
      }
    }
    min[b] = Math.max(-127, Math.floor(lo * 127));
    max[b] = Math.min(127, Math.ceil(hi * 127));
  }
  return { perSecond: buffer.sampleRate / BLOCK, min, max };
}
