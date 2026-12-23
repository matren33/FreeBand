/**
 * Limiteur à anticipation (« brickwall »).
 *
 * Garantie : aucun échantillon de sortie ne dépasse le plafond.
 * Preuve : à l'instant t, la sortie est x[t-N+1]. Le gain appliqué est la moyenne des N dernières
 * valeurs de h, et chaque h[k] (k de t-N+1 à t) est un minimum glissant dont la fenêtre contient
 * l'instant t-N+1. Chaque terme, donc la moyenne, est <= plafond / |x[t-N+1]|.
 *
 * Le retard de N-1 échantillons reste présent quand le limiteur est contourné : la latence est constante.
 */
export class LimiterCore {
  constructor(sampleRate, lookaheadSec = 0.005, releaseSec = 0.12) {
    this.size = Math.max(2, Math.round(sampleRate * lookaheadSec));
    this.release = 1 - Math.exp(-1 / (sampleRate * releaseSec));
    this.delay = [new Float32Array(this.size), new Float32Array(this.size)];
    this.box = new Float64Array(this.size).fill(1);
    this.boxSum = this.size;
    this.pos = 0;
    this.time = 0;
    this.held = 1;
    // File monotone (indices et valeurs) pour le minimum glissant en O(1) amorti.
    this.qv = new Float64Array(this.size);
    this.qt = new Float64Array(this.size);
    this.head = 0;
    this.count = 0;
  }

  get latency() { return this.size - 1; }

  process(input, output, frames, ceiling, enabled) {
    const n = this.size;
    const inL = input[0], inR = input[1] || input[0];
    const outL = output[0], outR = output[1];
    for (let i = 0; i < frames; i++) {
      const l = inL ? inL[i] : 0, r = inR ? inR[i] : 0;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const wanted = enabled && peak > ceiling ? ceiling / peak : 1;

      while (this.count && this.qt[this.head] <= this.time - n) { this.head = (this.head + 1) % n; this.count--; }
      while (this.count) {
        const last = (this.head + this.count - 1) % n;
        if (this.qv[last] < wanted) break;
        this.count--;
      }
      const slot = (this.head + this.count) % n;
      this.qv[slot] = wanted; this.qt[slot] = this.time; this.count++;
      const lowest = this.qv[this.head];

      // Descente immédiate, remontée douce : `held` ne dépasse jamais le minimum glissant.
      this.held = Math.min(lowest, this.held + (1 - this.held) * this.release);
      this.boxSum += this.held - this.box[this.pos];
      this.box[this.pos] = this.held;
      this.delay[0][this.pos] = l;
      this.delay[1][this.pos] = r;
      this.pos = (this.pos + 1) % n;
      if (this.pos === 0) { let s = 0; for (let k = 0; k < n; k++) s += this.box[k]; this.boxSum = s; }

      const gain = Math.min(1, this.boxSum / n);
      outL[i] = this.delay[0][this.pos] * gain;
      if (outR) outR[i] = this.delay[1][this.pos] * gain;
      this.time++;
    }
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('freeband-limiter', class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'ceiling', defaultValue: 0.891, minValue: 0.01, maxValue: 1, automationRate: 'k-rate' },
        { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      ];
    }
    constructor() { super(); this.core = new LimiterCore(sampleRate); }
    process(inputs, outputs, parameters) {
      const out = outputs[0];
      this.core.process(inputs[0], out, out[0].length, parameters.ceiling[0], parameters.enabled[0] >= 0.5);
      return true;
    }
  });
}
