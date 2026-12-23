import type { Mailbox } from './room';

/**
 * Rendez-vous par des relais MQTT publics, en WebSocket. Ils ne servent qu'à échanger les messages de connexion,
 * déjà chiffrés avec le code du salon : ni la musique ni les sons n'y passent.
 * Tous les relais de la liste sont utilisés en même temps : un seul en marche suffit.
 */
export const DEFAULT_RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];

export function parseRelays(text: string): string[] {
  const list = text.split(/\s+/).filter(Boolean);
  if (!list.length || list.length > 6) throw new Error('Indiquez de un à six relais.');
  for (const x of list) {
    let u: URL;
    try { u = new URL(x); } catch { throw new Error(`Adresse invalide : ${x.slice(0, 60)}`); }
    if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(u.hostname))) throw new Error('Un relais commence par wss://');
  }
  return list;
}

const encoder = new TextEncoder(), decoder = new TextDecoder();
const text = (s: string): number[] => { const b = encoder.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

export function packet(header: number, body: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const size: number[] = [];
  let n = body.length;
  do { const b = n % 128; n = Math.floor(n / 128); size.push(n ? b | 128 : b); } while (n);
  const out = new Uint8Array(1 + size.length + body.length);
  out[0] = header; out.set(size, 1); out.set(body, 1 + size.length);
  return out;
}

/** Extrait les paquets complets. `rest` garde un paquet coupé entre deux trames. */
export function packets(data: Uint8Array): { list: { type: number; flags: number; body: Uint8Array }[]; rest: Uint8Array } {
  const list: { type: number; flags: number; body: Uint8Array }[] = [];
  let at = 0;
  for (;;) {
    let size = 0, shift = 0, p = at + 1, done = false;
    while (p < data.length && shift <= 21) { const b = data[p++]!; size += (b & 127) * 2 ** shift; shift += 7; if (!(b & 128)) { done = true; break; } }
    if (!done || p + size > data.length) return { list, rest: data.slice(at) };
    list.push({ type: data[at]! >> 4, flags: data[at]! & 15, body: data.subarray(p, p + size) });
    at = p + size;
  }
}

const KEEPALIVE_S = 45;

class Relay {
  up = false;
  private ws: WebSocket | null = null;
  private stopped = false;
  private wait = 1000;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly url: string, private readonly topic: string, private readonly on: { text(t: string): void; up(): void }) { this.open(); }

  private open(): void {
    let ws: WebSocket;
    try { ws = new WebSocket(this.url, 'mqtt'); } catch { return; }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    let buffer = new Uint8Array(0), heard = Date.now();
    ws.onopen = () => ws.send(packet(0x10, [...text('MQTT'), 4, 2, 0, KEEPALIVE_S, ...text(`fb${crypto.randomUUID().replaceAll('-', '').slice(0, 18)}`)]));
    ws.onmessage = (e) => {
      heard = Date.now();
      const chunk = new Uint8Array(e.data as ArrayBuffer), all = new Uint8Array(buffer.length + chunk.length);
      all.set(buffer); all.set(chunk, buffer.length);
      const { list, rest } = packets(all);
      buffer = rest.length > 1024 * 1024 ? new Uint8Array(0) : new Uint8Array(rest);
      for (const p of list) {
        if (p.type === 2) { if (p.body[1] === 0) ws.send(packet(0x82, [0, 1, ...text(this.topic), 0])); else ws.close(); }
        else if (p.type === 9) {
          this.up = true; this.wait = 1000;
          clearInterval(this.ping);
          this.ping = setInterval(() => {
            // Une coupure du réseau ne ferme pas la connexion : l'absence de réponse la révèle.
            if (Date.now() - heard > KEEPALIVE_S * 1000) { this.up = false; ws.close(); } else if (ws.readyState === 1) ws.send(packet(0xc0, []));
          }, KEEPALIVE_S * 400);
          this.on.up();
        } else if (p.type === 3) this.on.text(decoder.decode(p.body.subarray(2 + (p.body[0]! << 8 | p.body[1]!) + ((p.flags & 6) ? 2 : 0))));
      }
    };
    ws.onclose = () => {
      this.up = false;
      clearInterval(this.ping);
      if (this.stopped) return;
      this.timer = setTimeout(() => this.open(), this.wait);
      this.wait = Math.min(30_000, this.wait * 2);
    };
  }
  send(t: string): void { if (this.up && this.ws?.readyState === 1) this.ws.send(packet(0x30, [...text(this.topic), ...encoder.encode(t)])); }
  close(): void { this.stopped = true; clearTimeout(this.timer); clearInterval(this.ping); this.ws?.close(); }
}

export class RelayMailbox implements Mailbox {
  onreconnect: (() => void) | null = null;
  private relays: Relay[] = [];
  private readonly seen = new Set<string>();
  constructor(private readonly urls: readonly string[], private readonly topic: string, private readonly patienceMs = 10_000) {}

  get connected(): boolean { return (globalThis.navigator?.onLine ?? true) && this.relays.some((r) => r.up); }

  subscribe(onText: (t: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { void this.close(); reject(new Error('Le service de rendez-vous ne répond pas. Vérifiez votre connexion, ou changez de relais dans les réglages.')); }, this.patienceMs);
      let first = true;
      this.relays = this.urls.map((url) => new Relay(url, `freeband/v2/${this.topic}`, {
        // Le même message arrive une fois par relais.
        text: (t) => {
          if (t.length > 64 * 1024 || this.seen.has(t)) return;
          this.seen.add(t);
          if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value!);
          onText(t);
        },
        up: () => { clearTimeout(timer); if (first) { first = false; resolve(); } else this.onreconnect?.(); },
      }));
    });
  }
  async post(t: string): Promise<void> { for (const r of this.relays) r.send(t); }
  async close(): Promise<void> { for (const r of this.relays) r.close(); this.relays = []; }
}
