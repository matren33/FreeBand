export interface RecorderOptions {
  deviceId?: string;
  onLevel?: (peak: number) => void;
}

export interface Take {
  channels: Float32Array[];
  sampleRate: number;
  /** Instant (horloge audio) du premier échantillon. */
  startTime: number;
}

/** Message lisible pour chaque refus possible de `getUserMedia`. */
export function micErrorMessage(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'Accès au micro refusé. Autorisez-le dans les réglages du site, puis réessayez.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Aucune entrée audio trouvée. Branchez un micro ou choisissez une autre entrée.';
  if (name === 'NotReadableError') return 'L\'entrée audio est occupée par une autre application.';
  return `Entrée audio indisponible : ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * Entrée micro ou ligne, capturée par AudioWorklet.
 * MediaRecorder n'est pas utilisé : il compresse avec perte et ne donne pas l'instant du premier échantillon.
 */
export class Recorder {
  private chunks: Float32Array[][] = [];
  private firstFrame: number | null = null;
  private done: (() => void) | null = null;
  recording = false;

  private constructor(
    private readonly ctx: AudioContext,
    readonly stream: MediaStream,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
    options: RecorderOptions,
  ) {
    node.port.onmessage = ({ data }) => {
      if (data.type === 'level') options.onLevel?.(data.peak);
      else if (data.type === 'first') this.firstFrame = data.frame;
      else if (data.type === 'data') this.chunks.push(data.channels);
      else if (data.type === 'done') this.done?.();
    };
  }

  /** Demande la permission. À appeler sur un geste explicite, jamais au chargement de la page. */
  static async open(ctx: AudioContext, options: RecorderOptions = {}): Promise<Recorder> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Le micro exige HTTPS ou localhost.');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
        // Traitements prévus pour la voix en visioconférence : ils abîment la musique et ajoutent du retard.
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: 2 },
      },
    });
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'freeband-recorder', { numberOfInputs: 1, numberOfOutputs: 1 });
    // Une sortie muette garde le nœud actif dans tous les navigateurs.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node).connect(mute).connect(ctx.destination);
    return new Recorder(ctx, stream, source, node, options);
  }

  /** Latence d'entrée annoncée par le pilote, en secondes. */
  get inputLatency(): number {
    const s = this.stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined;
    return s?.latency ?? 0;
  }

  start(at: number): void {
    this.chunks = [];
    this.firstFrame = null;
    this.recording = true;
    this.node.port.postMessage({ type: 'start', frame: Math.round(at * this.ctx.sampleRate) });
  }

  async stop(tailSec: number): Promise<Take | null> {
    if (!this.recording) return null;
    this.recording = false;
    // Le dernier son joué arrive en retard : on garde la queue correspondante.
    const until = Math.round((this.ctx.currentTime + tailSec) * this.ctx.sampleRate);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, tailSec * 1000 + 1500);
      this.done = () => { clearTimeout(timer); resolve(); };
      this.node.port.postMessage({ type: 'stop', frame: until });
    });
    this.done = null;
    if (this.firstFrame === null || !this.chunks.length) return null;
    const count = this.chunks[0]!.length;
    const length = this.chunks.reduce((n, c) => n + c[0]!.length, 0);
    const channels = Array.from({ length: count }, (_, c) => {
      const out = new Float32Array(length);
      let at = 0;
      for (const chunk of this.chunks) { out.set(chunk[c]!, at); at += chunk[c]!.length; }
      return out;
    });
    this.chunks = [];
    return { channels: dropDuplicate(channels), sampleRate: this.ctx.sampleRate, startTime: this.firstFrame / this.ctx.sampleRate };
  }

  /** Éteint le voyant du micro : les pistes sont vraiment arrêtées. */
  close(): void {
    this.source.disconnect();
    this.node.disconnect();
    this.node.port.close();
    this.stream.getTracks().forEach((t) => t.stop());
  }
}

/** Un micro mono livré en « faux stéréo » : un seul canal suffit, le fichier est deux fois plus petit. */
function dropDuplicate(channels: Float32Array[]): Float32Array[] {
  const [l, r] = channels;
  if (!l || !r) return channels;
  for (let i = 0; i < l.length; i++) if (l[i] !== r[i]) return channels;
  return [l];
}
