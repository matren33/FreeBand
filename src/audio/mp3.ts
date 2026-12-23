import { toPcm16 } from './util';

/** Export MP3. Aucun navigateur ne sait en écrire : l'encodeur est chargé seulement au premier export. */
export async function encodeMp3(channels: readonly Float32Array[], onProgress: (done: number) => void = () => undefined, kbps = 256): Promise<Uint8Array> {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const left = toPcm16(channels[0]!), right = toPcm16(channels[1] ?? channels[0]!);
  const encoder = new Mp3Encoder(2, 48000, kbps);
  const parts: Uint8Array[] = [];
  const keep = (b: ArrayLike<number>) => { if (b.length) parts.push(Uint8Array.from(b)); };
  const FRAME = 1152, BATCH = FRAME * 64;
  for (let at = 0; at < left.length; at += FRAME) {
    keep(encoder.encodeBuffer(left.subarray(at, at + FRAME), right.subarray(at, at + FRAME)));
    // L'écran reste vivant pendant le calcul.
    if (at % BATCH === 0) { onProgress(at / left.length); await new Promise((r) => setTimeout(r)); }
  }
  keep(encoder.flush());
  onProgress(1);
  return join(parts);
}

export function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
