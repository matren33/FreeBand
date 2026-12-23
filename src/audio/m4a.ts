import { join } from './mp3';

/** Export M4A : AAC encodé par le navigateur (WebCodecs), conteneur MP4 écrit ici. */

const config: AudioEncoderConfig = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 };
const FRAME = 1024;

export async function canEncodeM4a(): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined') return false;
  try { return (await AudioEncoder.isConfigSupported(config)).supported === true; } catch { return false; }
}

const u16 = (...v: number[]): Uint8Array => Uint8Array.from(v.flatMap((x) => [(x >> 8) & 255, x & 255]));
const u32 = (...v: number[]): Uint8Array => Uint8Array.from(v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]));
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const box = (name: string, ...parts: Uint8Array[]): Uint8Array => { const body = join(parts); return join([u32(body.length + 8), text(name), body]); };
const zeros = (n: number): Uint8Array => new Uint8Array(n);
const descriptor = (tag: number, ...parts: Uint8Array[]): Uint8Array => { const body = join(parts); return join([Uint8Array.of(tag, 0x80, 0x80, 0x80, body.length), body]); };

/** `skip` : échantillons ajoutés au début par l'encodeur. La liste de montage les fait sauter à la lecture. */
export function muxM4a(aacConfig: Uint8Array, frames: readonly Uint8Array[], samples: number, skip: number): Uint8Array {
  const total = frames.length * FRAME, matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
  const esds = box('esds', u32(0), descriptor(3, u16(1), zeros(1),
    descriptor(4, Uint8Array.of(0x40, 0x15, 0, 0, 0), u32(config.bitrate!, config.bitrate!), descriptor(5, aacConfig)), descriptor(6, Uint8Array.of(2))));
  const entry = box('mp4a', zeros(6), u16(1), zeros(8), u16(2, 16, 0, 0), u32(48000 * 65536), esds);
  const moov = (offset: number) => box('moov',
    box('mvhd', u32(0, 0, 0, 48000, samples, 0x10000), u16(0x100, 0), zeros(8), matrix, zeros(24), u32(2)),
    box('trak',
      box('tkhd', u32(3, 0, 0, 1, 0, samples), zeros(8), u16(0, 0, 0x100, 0), matrix, u32(0, 0)),
      box('edts', box('elst', u32(0, 1, samples, skip, 0x10000))),
      box('mdia',
        box('mdhd', u32(0, 0, 0, 48000, total), u16(0x55c4, 0)),
        box('hdlr', u32(0, 0), text('soun'), zeros(12), text('FreeBand\0')),
        box('minf', box('smhd', u32(0, 0)), box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
          box('stbl', box('stsd', u32(0, 1), entry), box('stts', u32(0, 1, frames.length, FRAME)), box('stsc', u32(0, 1, 1, frames.length, 1)),
            box('stsz', u32(0, 0, frames.length), join(frames.map((f) => u32(f.length)))), box('stco', u32(0, 1, offset)))))));
  const head = box('ftyp', text('M4A '), u32(0), text('M4A mp42isom'));
  return join([head, moov(head.length + moov(0).length + 8), box('mdat', ...frames)]);
}

async function encode(channels: readonly Float32Array[], onProgress: (done: number) => void): Promise<{ aac: Uint8Array; frames: Uint8Array[] }> {
  const length = channels[0]!.length, frames: Uint8Array[] = [];
  let aac: Uint8Array | null = null, failure: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !aac) aac = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength).slice();
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      frames.push(data);
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config);
  const BLOCK = FRAME * 8;
  // Du silence en plus : l'encodeur garde quelques trames d'avance.
  for (let at = 0; at < length + FRAME * 5 && !failure; at += BLOCK) {
    const planar = new Float32Array(BLOCK * 2);
    for (let c = 0; c < 2; c++) if (at < length) planar.set((channels[c] ?? channels[0]!).subarray(at, Math.min(length, at + BLOCK)), c * BLOCK);
    const data = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: BLOCK, numberOfChannels: 2, timestamp: Math.round((at / 48000) * 1e6), data: planar });
    encoder.encode(data);
    data.close();
    while (encoder.encodeQueueSize > 32 && !failure) await new Promise((r) => setTimeout(r, 4));
    onProgress(Math.min(1, at / length));
  }
  if (!failure) await encoder.flush();
  if (encoder.state !== 'closed') encoder.close();
  if (failure) throw failure;
  // AAC-LC, 48 kHz, stéréo.
  return { aac: aac ?? Uint8Array.of(0x11, 0x90), frames };
}

let measured: Promise<number> | null = null;
/** Le retard dépend de l'encodeur du système : un clic encodé puis relu le donne, une fois par visite. */
function encoderDelay(): Promise<number> {
  measured ??= (async () => {
    const AT = 4800, click = new Float32Array(9600);
    for (let i = 0; i < 64; i++) click[AT - 32 + i] = 0.8 * Math.sin((Math.PI * i) / 64) ** 2;
    const { aac, frames } = await encode([click, click], () => undefined);
    const back = (await new OfflineAudioContext(2, 1, 48000).decodeAudioData(muxM4a(aac, frames, frames.length * FRAME, 0).buffer as ArrayBuffer)).getChannelData(0);
    let best = 0;
    for (let i = 0; i < back.length; i++) if (Math.abs(back[i]!) > Math.abs(back[best]!)) best = i;
    const delay = best - AT;
    return delay >= 0 && delay <= 4096 ? delay : FRAME;
  })().catch(() => FRAME);
  return measured;
}

/** `channels` doit être à 48 kHz. */
export async function encodeM4a(channels: readonly Float32Array[], onProgress: (done: number) => void = () => undefined): Promise<Uint8Array> {
  if (!(await canEncodeM4a())) throw new Error('Ce navigateur ne sait pas écrire de M4A. Choisissez MP3.');
  const skip = await encoderDelay(), samples = channels[0]!.length;
  const { aac, frames } = await encode(channels, onProgress);
  return muxM4a(aac, frames.slice(0, Math.ceil((samples + skip) / FRAME) + 1), samples, skip);
}
