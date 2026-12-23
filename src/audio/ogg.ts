/** Export Ogg Opus : encodage par WebCodecs, conteneur Ogg écrit ici. Aucune dépendance WASM. */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let r = n << 24;
  for (let i = 0; i < 8; i++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});

export function oggCrc(data: Uint8Array): number {
  let crc = 0;
  for (const b of data) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 255]!) >>> 0;
  return crc;
}

export interface OpusPacket { data: Uint8Array; samples: number }

export function opusHead(channels: number, preSkip: number, inputRate: number): Uint8Array {
  const out = new Uint8Array(19);
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode('OpusHead'));
  out[8] = 1; out[9] = channels;
  v.setUint16(10, preSkip, true);
  v.setUint32(12, inputRate, true);
  return out;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode('FreeBand');
  const out = new Uint8Array(8 + 4 + vendor.length + 4);
  out.set(new TextEncoder().encode('OpusTags'));
  new DataView(out.buffer).setUint32(8, vendor.length, true);
  out.set(vendor, 12);
  return out;
}

function page(packets: Uint8Array[], granule: number, serial: number, sequence: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) { for (let n = p.length; ; n -= 255) { lacing.push(Math.min(255, n)); if (n < 255) break; } }
  const body = packets.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(27 + lacing.length + body);
  const v = new DataView(out.buffer);
  out.set(new TextEncoder().encode('OggS'));
  out[5] = flags;
  v.setBigInt64(6, BigInt(granule), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, sequence, true);
  out[26] = lacing.length;
  out.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) { out.set(p, at); at += p.length; }
  v.setUint32(22, oggCrc(out), true);
  return out;
}

/** Assemble les paquets. `totalSamples` (48 kHz, sans pré-saut) fixe la fin exacte. */
export function muxOggOpus(head: Uint8Array, packets: readonly OpusPacket[], totalSamples: number, serial = 0x46424e44): Uint8Array {
  const preSkip = new DataView(head.buffer, head.byteOffset).getUint16(10, true);
  const pages = [page([head], 0, serial, 0, 2), page([opusTags()], 0, serial, 1, 0)];
  const end = preSkip + totalSamples;
  let batch: Uint8Array[] = [], segments = 0, granule = 0;
  packets.forEach((p, i) => {
    const need = Math.floor(p.data.length / 255) + 1;
    // 255 segments par page au plus, et environ une seconde par page pour la recherche.
    if (batch.length && (segments + need > 255 || batch.length >= 50)) {
      pages.push(page(batch, granule, serial, pages.length, 0));
      batch = []; segments = 0;
    }
    batch.push(p.data); segments += need; granule += p.samples;
    if (i === packets.length - 1) pages.push(page(batch, Math.min(granule, end), serial, pages.length, 4));
  });
  const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) { out.set(p, at); at += p.length; }
  return out;
}

const config = (channels: number, bitrate: number): AudioEncoderConfig => ({ codec: 'opus', sampleRate: 48000, numberOfChannels: channels, bitrate });

export async function canEncodeOgg(): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined') return false;
  try { return (await AudioEncoder.isConfigSupported(config(2, 192000))).supported === true; } catch { return false; }
}

/** `channels` doit être à 48 kHz : le rendu hors ligne est fait à cette fréquence. */
export async function encodeOgg(channels: readonly Float32Array[], bitrate = 192000): Promise<Uint8Array> {
  if (!(await canEncodeOgg())) throw new Error('Ce navigateur ne sait pas encoder en Opus. Exportez en WAV.');
  const count = channels.length, frames = channels[0]!.length;
  const packets: OpusPacket[] = [];
  let head: Uint8Array | null = null;
  let failure: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !head) {
        const bytes = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength);
        if (new TextDecoder().decode(bytes.subarray(0, 8)) === 'OpusHead') head = bytes.slice();
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, samples: Math.round(((chunk.duration ?? 20000) * 48) / 1000) });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config(count, bitrate));
  const BLOCK = 9600;
  const fallback = 312;
  // Du silence en plus pour pousser hors de l'encodeur les derniers échantillons utiles.
  for (let at = 0; at < frames + 4800; at += BLOCK) {
    if (failure) break;
    const planar = new Float32Array(BLOCK * count);
    for (let c = 0; c < count; c++) if (at < frames) planar.set(channels[c]!.subarray(at, Math.min(frames, at + BLOCK)), c * BLOCK);
    const data = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: BLOCK, numberOfChannels: count, timestamp: Math.round((at / 48000) * 1e6), data: planar });
    encoder.encode(data);
    data.close();
    if (encoder.encodeQueueSize > 32) await new Promise((r) => setTimeout(r, 4));
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  head ??= opusHead(count, fallback, 48000);
  const needed = new DataView(head.buffer, head.byteOffset).getUint16(10, true) + frames;
  let total = 0;
  const used = packets.filter((p) => { const keep = total < needed; total += p.samples; return keep; });
  return muxOggOpus(head, used, frames);
}
