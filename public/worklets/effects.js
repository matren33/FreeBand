/**
 * Effets que les nœuds standard de Web Audio ne savent pas faire.
 * Chaque cœur est une classe sans dépendance, essayée hors du navigateur :
 * `process(l, r, outL, outR, n, p)`, où `p` contient les réglages du bloc.
 */
const db = (x) => 20 * Math.log10(x + 1e-9);
const gain = (d) => 10 ** (d / 20);
/** Coefficient d'un lissage exponentiel de `sec` secondes. */
const smooth = (sec, rate) => (sec <= 0 ? 1 : 1 - Math.exp(-1 / (sec * rate)));

export class GateCore {
  constructor(rate) { this.rate = rate; this.env = 0; this.g = 1; this.hold = 0; this.open = false; }
  process(l, r, outL, outR, n, p) {
    const up = gain(p.threshold), down = up * 0.63, floor = p.range <= -80 ? 0 : gain(p.range);
    const attack = smooth(p.attack, this.rate), release = smooth(p.release, this.rate), fall = smooth(0.01, this.rate);
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(l[i]), Math.abs(r[i]));
      this.env = x > this.env ? x : this.env + (x - this.env) * fall;
      if (this.env >= up) { this.open = true; this.hold = p.hold * this.rate; }
      // Fermeture 4 dB plus bas que l'ouverture : la porte ne claque pas autour du seuil.
      else if (this.env < down && this.hold-- <= 0) this.open = false;
      const to = this.open ? 1 : floor;
      this.g += (to - this.g) * (to > this.g ? attack : release);
      outL[i] = l[i] * this.g; outR[i] = r[i] * this.g;
    }
  }
}

/** Ne baisse que la bande aiguë, au moment où elle dépasse le seuil. */
export class DeEsserCore {
  constructor(rate) { this.rate = rate; this.s = [0, 0, 0, 0]; this.env = 0; }
  process(l, r, outL, outR, n, p) {
    const s = this.s, k = 1 - Math.exp((-2 * Math.PI * p.frequency) / this.rate), up = smooth(0.0008, this.rate), fall = smooth(0.05, this.rate);
    const limit = gain(p.threshold);
    for (let i = 0; i < n; i++) {
      s[0] += (l[i] - s[0]) * k; s[1] += (s[0] - s[1]) * k;
      s[2] += (r[i] - s[2]) * k; s[3] += (s[2] - s[3]) * k;
      const hl = l[i] - s[1], hr = r[i] - s[3];
      const x = Math.max(Math.abs(hl), Math.abs(hr));
      this.env += (x - this.env) * (x > this.env ? up : fall);
      const g = this.env > limit ? gain(-Math.min(p.range, db(this.env) - p.threshold)) : 1;
      outL[i] = s[1] + hl * g; outR[i] = s[3] + hr * g;
    }
  }
}

export class CrushCore {
  constructor(rate) { this.rate = rate; this.phase = 1; this.l = 0; this.r = 0; }
  process(l, r, outL, outR, n, p) {
    const q = 2 ** (p.bits - 1), step = Math.min(1, p.rate / this.rate);
    for (let i = 0; i < n; i++) {
      this.phase += step;
      if (this.phase >= 1) { this.phase -= 1; this.l = Math.round(l[i] * q) / q; this.r = Math.round(r[i] * q) / q; }
      outL[i] = this.l; outR[i] = this.r;
    }
  }
}

/** Compare des enveloppes rapides et lentes : agit sur la forme du son, quel que soit son niveau. */
export class TransientCore {
  constructor(rate) { this.rate = rate; this.fast = 0; this.slow = 0; this.short = 0; this.long = 0; this.g = 1; }
  process(l, r, outL, outR, n, p) {
    const a1 = smooth(0.001, this.rate), a2 = smooth(0.025, this.rate), r1 = smooth(0.12, this.rate), r2 = smooth(0.03, this.rate), r3 = smooth(0.35, this.rate), glide = smooth(0.0015, this.rate);
    let to = this.g;
    for (let i = 0; i < n; i++) {
      const x = Math.max(Math.abs(l[i]), Math.abs(r[i]));
      this.fast += (x - this.fast) * (x > this.fast ? a1 : r1);
      this.slow += (x - this.slow) * (x > this.slow ? a2 : r1);
      this.short += (x - this.short) * (x > this.short ? a1 : r2);
      this.long += (x - this.long) * (x > this.long ? a1 : r3);
      if (i % 16 === 0) {
        const quiet = this.fast < 1e-4;
        const hit = quiet ? 0 : Math.min(1, Math.max(0, db(this.fast) - db(this.slow) - 3) / 7);
        const tail = quiet ? 0 : Math.min(1, Math.max(0, db(this.long) - db(this.short)) / 12);
        to = gain(p.attack * hit + p.sustain * tail);
      }
      this.g += (to - this.g) * glide;
      outL[i] = l[i] * this.g; outR[i] = r[i] * this.g;
    }
  }
}

/** Période de la voix, en échantillons, par la méthode YIN sur un signal réduit à 12 kHz. 0 : pas de note nette. */
export class PitchDetector {
  constructor(rate) {
    this.step = Math.max(1, Math.round(rate / 12000));
    this.rate = rate / this.step;
    this.maxLag = Math.ceil(this.rate / 70); this.minLag = Math.floor(this.rate / 1000); this.window = this.maxLag * 2;
    this.x = new Float32Array(this.window + this.maxLag + 1);
    this.d = new Float32Array(this.maxLag + 1);
    this.fill = 0; this.sum = 0; this.count = 0; this.period = 0;
  }
  push(v) {
    this.sum += v;
    if (++this.count < this.step) return false;
    this.x[this.fill++] = this.sum / this.step;
    this.sum = 0; this.count = 0;
    if (this.fill < this.x.length) return false;
    this.measure();
    // Une mesure toutes les 10 ms environ.
    const hop = Math.round(this.rate / 100);
    this.x.copyWithin(0, hop);
    this.fill = this.x.length - hop;
    return true;
  }
  measure() {
    const { x, d, window: w, maxLag } = this;
    let energy = 0, total = 0, found = 0;
    for (let i = 0; i < w; i++) energy += x[i] * x[i];
    this.period = 0;
    if (energy / w < 1e-6) return;
    d[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = 0; i < w; i++) { const e = x[i] - x[i + lag]; s += e * e; }
      total += s;
      d[lag] = total > 0 ? (s * lag) / total : 1;
    }
    for (let lag = this.minLag; lag < maxLag; lag++) {
      if (d[lag] > 0.15) continue;
      while (lag + 1 < maxLag && d[lag + 1] < d[lag]) lag++;
      found = lag;
      break;
    }
    if (!found) return;
    const a = d[found - 1], b = d[found], c = d[found + 1], curve = a - 2 * b + c;
    this.period = (found + (curve > 0 ? (0.5 * (a - c)) / curve : 0)) * this.step;
  }
}

const RING = 16384, MASK = RING - 1, FADE = 256;

/**
 * Change la hauteur sans changer la durée : la tête de lecture avance plus ou moins vite que l'écriture,
 * et saute d'un nombre entier de périodes quand elle s'en écarte trop. Le raccord tombe donc en phase.
 */
export class PitchCore {
  constructor(rate) {
    this.rate = rate; this.detector = new PitchDetector(rate);
    this.l = new Float32Array(RING); this.r = new Float32Array(RING);
    this.at = 0; this.d = 3; this.old = 3; this.fade = 0;
  }
  /** `ratio(period)` est relu à chaque bloc. */
  shift(l, r, outL, outR, n, ratio) {
    const drift = 1 - ratio, low = 3 + FADE * Math.max(0, -drift);
    for (let i = 0; i < n; i++) {
      this.l[this.at] = l[i]; this.r[this.at] = r[i];
      this.detector.push((l[i] + r[i]) * 0.5);
      if (this.fade > 0) {
        const g = this.fade-- / FADE;
        outL[i] = this.read(this.l, this.old) * g + this.read(this.l, this.d) * (1 - g);
        outR[i] = this.read(this.r, this.old) * g + this.read(this.r, this.d) * (1 - g);
        this.old = Math.max(3, this.old + drift);
      } else {
        outL[i] = this.read(this.l, this.d); outR[i] = this.read(this.r, this.d);
        const period = this.detector.period || this.rate * 0.012;
        const jump = Math.ceil(Math.max(480, FADE * 1.3 * Math.abs(drift)) / period) * period;
        const to = drift < 0 && this.d <= low ? this.d + jump : drift > 0 && this.d >= low + jump ? this.d - jump : 0;
        if (to) { this.old = this.d; this.d = to; this.fade = FADE; }
      }
      this.d = Math.max(3, this.d + drift);
      this.at = (this.at + 1) & MASK;
    }
  }
  /** Interpolation cubique : garde les aigus. */
  read(x, delay) {
    const p = this.at - delay + RING, k = Math.floor(p), t = p - k;
    const a = x[(k - 1) & MASK], b = x[k & MASK], c = x[(k + 1) & MASK], e = x[(k + 2) & MASK];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - e + t * (3 * (b - c) + e - a)));
  }
  process(l, r, outL, outR, n, p) { this.shift(l, r, outL, outR, n, 2 ** ((p.semitones + p.cents / 100) / 12)); }
}

const SCALES = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], [0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10], [0, 2, 4, 7, 9], [0, 3, 5, 7, 10]];

/** Note de la gamme la plus proche, en numéro MIDI. */
export function nearestNote(midi, key, scale) {
  const notes = SCALES[scale] ?? SCALES[0];
  let best = midi, gap = Infinity;
  for (let n = Math.floor(midi) - 3; n <= Math.ceil(midi) + 3; n++) {
    if (!notes.includes((((n - key) % 12) + 12) % 12)) continue;
    if (Math.abs(n - midi) < gap) { gap = Math.abs(n - midi); best = n; }
  }
  return best;
}

export class TuneCore extends PitchCore {
  constructor(rate) { super(rate); this.shiftBy = 0; }
  process(l, r, outL, outR, n, p) {
    const { period } = this.detector;
    let to = 0;
    if (period) { const midi = 69 + 12 * Math.log2(this.rate / period / 440); to = (nearestNote(midi, Math.round(p.key), Math.round(p.scale)) - midi) * p.amount; }
    this.shiftBy += (to - this.shiftBy) * (p.speed <= 0 ? 1 : 1 - Math.exp(-n / (p.speed * this.rate)));
    this.shift(l, r, outL, outR, n, 2 ** (this.shiftBy / 12));
  }
}

if (typeof registerProcessor === 'function') {
  const register = (name, Core, parameters) => registerProcessor(`freeband-${name}`, class extends AudioWorkletProcessor {
    static get parameterDescriptors() { return Object.entries(parameters).map(([key, [defaultValue, minValue, maxValue]]) => ({ name: key, defaultValue, minValue, maxValue, automationRate: 'k-rate' })); }
    constructor() {
      super();
      this.core = new Core(sampleRate); this.values = {}; this.alive = true; this.silence = new Float32Array(128);
      // Sans ce signal, un effet retiré continuerait de calculer dans le vide.
      this.port.onmessage = () => { this.alive = false; };
    }
    process([input], [output], values) {
      for (const key in values) this.values[key] = values[key][0];
      const l = input[0] ?? this.silence;
      this.core.process(l, input[1] ?? l, output[0], output[1], output[0].length, this.values);
      return this.alive;
    }
  });
  register('gate', GateCore, { threshold: [-45, -100, 0], attack: [0.002, 0, 1], hold: [0.05, 0, 2], release: [0.12, 0, 4], range: [-80, -80, 0] });
  register('deesser', DeEsserCore, { frequency: [6000, 1000, 16000], threshold: [-30, -80, 0], range: [10, 0, 40] });
  register('crush', CrushCore, { bits: [8, 1, 24], rate: [12000, 100, 192000] });
  register('transient', TransientCore, { attack: [0, -24, 24], sustain: [0, -24, 24] });
  register('pitch', PitchCore, { semitones: [0, -24, 24], cents: [0, -100, 100] });
  register('tune', TuneCore, { key: [0, 0, 11], scale: [0, 0, 4], amount: [1, 0, 1], speed: [0.02, 0, 2] });
}
