import { seededRandom } from './util';

export interface PluckShape {
  /** 0 : sourd, 1 : brillant. */
  tone: number;
  /** Durée jusqu'à -60 dB pour un la2 (220 Hz), en secondes. Les graves durent plus longtemps. */
  decay: number;
  /** Point d'attaque sur la corde : 0,05 au chevalet, 0,5 au milieu. */
  position: number;
}

const MAX_SECONDS = 6;

/**
 * Corde pincée, modèle de Karplus-Strong : un bruit court circule dans une ligne à retard d'une période
 * et perd ses aigus à chaque tour. Le filtre passe-tout donne la fraction d'échantillon qui accorde la note.
 * Fonction pure et déterministe : la lecture et l'export donnent la même corde.
 */
export function pluckSamples(rate: number, hz: number, { tone, decay, position }: PluckShape): Float32Array<ArrayBuffer> {
  const period = rate / hz;
  const damp = 0.5 - 0.44 * tone;
  const size = Math.floor(period - damp - 0.1);
  const rest = period - damp - size;
  const allpass = (1 - rest) / (1 + rest);
  const seconds = decay * (220 / hz) ** 0.35;
  const loss = 10 ** (-3 / (hz * seconds));

  const random = seededRandom(Math.round(hz * 100));
  const burst = new Float32Array(size);
  const smooth = 0.75 * (1 - tone);
  let low = 0;
  for (let i = 0; i < size; i++) { low = (1 - smooth) * (random() * 2 - 1) + smooth * low; burst[i] = low; }
  // Pincer à une fraction de la corde annule les harmoniques qui ont un nœud à cet endroit.
  const shift = Math.max(1, Math.round(position * size));
  const line = Float32Array.from(burst, (v, i) => v - burst[(i - shift + size) % size]!);
  const mean = line.reduce((a, v) => a + v, 0) / size;
  for (let i = 0; i < size; i++) line[i]! -= mean;

  const out = new Float32Array(Math.ceil(Math.min(MAX_SECONDS, seconds) * rate));
  let p = 0, before = 0, apIn = 0, apOut = 0, peak = 1e-6;
  for (let i = 0; i < out.length; i++) {
    const x = line[p]!;
    const s = loss * ((1 - damp) * x + damp * before);
    before = x;
    apOut = allpass * s + apIn - allpass * apOut;
    apIn = s;
    line[p] = apOut;
    if (++p === size) p = 0;
    out[i] = x;
    peak = Math.max(peak, Math.abs(x));
  }
  const attack = Math.round(rate * 0.0006), fade = Math.min(out.length, Math.round(rate * 0.06));
  for (let i = 0; i < out.length; i++) out[i]! *= (Math.min(1, i / attack) * Math.min(1, (out.length - 1 - i) / fade)) / peak;
  return out;
}
