import { seededRandom } from './util';

export type WavFormat = 'pcm16' | 'pcm24' | 'float32';

/** Encodeur RIFF/WAVE. Le tremblement (dither) 16 bits est à graine fixe : même entrée, mêmes octets, même empreinte. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number, format: WavFormat = 'pcm24'): Uint8Array {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  if (!count || channels.some((c) => c.length !== frames)) throw new Error('Canaux absents ou de longueurs différentes');
  const bytes = { pcm16: 2, pcm24: 3, float32: 4 }[format];
  const dataSize = frames * count * bytes;
  if (dataSize > 0xffffffff - 64) throw new Error('Fichier WAV supérieur à 4 Go');
  const pad = dataSize & 1;
  const out = new Uint8Array(44 + dataSize + pad);
  const view = new DataView(out.buffer);
  const tag = (at: number, s: string) => { for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); view.setUint32(4, 36 + dataSize + pad, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, format === 'float32' ? 3 : 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * bytes, true);
  view.setUint16(32, count * bytes, true);
  view.setUint16(34, bytes * 8, true);
  tag(36, 'data'); view.setUint32(40, dataSize, true);

  const random = seededRandom(1);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const x = channels[c]![i]!;
      if (format === 'float32') view.setFloat32(at, x, true);
      else if (format === 'pcm16') {
        const v = x === 0 ? 0 : Math.round(x * 32767 + random() - random());
        view.setInt16(at, Math.max(-32768, Math.min(32767, v)), true);
      } else {
        const v = Math.max(-8388608, Math.min(8388607, Math.round(x * 8388607)));
        out[at] = v & 255; out[at + 1] = (v >> 8) & 255; out[at + 2] = (v >> 16) & 255;
      }
      at += bytes;
    }
  }
  return out;
}
