/**
 * Capture PCM brute, datée à l'échantillon près par `currentFrame`.
 * Les blocs sont transférés (sans copie) : pas de SharedArrayBuffer, donc pas de COOP/COEP requis.
 */
const BATCH = 4096;

registerProcessor('freeband-recorder', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.from = Infinity;
    this.until = Infinity;
    this.fill = 0;
    this.buffers = null;
    this.peak = 0;
    this.sinceMeter = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start') { this.from = data.frame; this.until = Infinity; this.first = null; }
      if (data.type === 'stop') this.until = data.frame;
    };
  }

  flush() {
    if (!this.buffers || !this.fill) return;
    const channels = this.buffers.map((b) => b.slice(0, this.fill));
    this.port.postMessage({ type: 'data', channels }, channels.map((c) => c.buffer));
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const frames = input[0] ? input[0].length : 128;
    if (input[0]) for (let i = 0; i < frames; i++) this.peak = Math.max(this.peak, Math.abs(input[0][i]));
    this.sinceMeter += frames;
    if (this.sinceMeter >= 2048) { this.port.postMessage({ type: 'level', peak: this.peak }); this.peak = 0; this.sinceMeter = 0; }

    if (currentFrame + frames > this.from && this.from !== Infinity) {
      if (!this.buffers) this.buffers = Array.from({ length: Math.max(1, Math.min(2, input.length)) }, () => new Float32Array(BATCH));
      for (let i = 0; i < frames; i++) {
        const frame = currentFrame + i;
        if (frame < this.from || frame >= this.until) continue;
        if (this.first === null) { this.first = frame; this.port.postMessage({ type: 'first', frame }); }
        for (let c = 0; c < this.buffers.length; c++) {
          const src = input[c] || input[0];
          this.buffers[c][this.fill] = src ? src[i] : 0;
        }
        if (++this.fill === BATCH) this.flush();
      }
      if (currentFrame + frames >= this.until) {
        this.flush();
        this.port.postMessage({ type: 'done' });
        this.from = Infinity;
        this.buffers = null;
      }
    }
    return true;
  }
});
