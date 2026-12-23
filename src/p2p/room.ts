import { sha256Hex } from '../model/hash';
import type { GitLabApi } from '../gitlab/api';
import { PeerLink, type Description } from './webrtc';
import type { Wire } from './session';

/**
 * Salon éphémère : échange automatique des offres et réponses WebRTC par une « boîte aux lettres ».
 * La boîte ne voit que du texte chiffré : un SDP contient des adresses IP.
 */
export interface Mailbox {
  post(text: string): Promise<void>;
  /** Livre les messages postés APRÈS l'abonnement. */
  subscribe(onText: (text: string) => void, onError: (e: Error) => void): Promise<void>;
  close(): Promise<void>;
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** 12 caractères, environ 59 bits : assez avec PBKDF2 pour un salon de quelques minutes. */
export function newRoomCode(): string {
  let out = '';
  while (out.length < 12) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 248 && out.length < 12) out += ALPHABET[b % 31];
  return out.replace(/(.{4})(?=.)/g, '$1-');
}
export const cleanRoomCode = (code: string): string => {
  const c = code.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (c.length !== 12) throw new Error('Code de salon invalide : 12 caractères attendus.');
  return c;
};

/** Nom public du salon : ne révèle pas le code. */
export const roomTopic = async (code: string): Promise<string> => (await sha256Hex(`freeband-topic:${cleanRoomCode(code)}`)).slice(0, 12);

async function roomKey(code: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(cleanRoomCode(code)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('freeband-room-v1'), iterations: 300_000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

interface Envelope { from: string; to: string | null; kind: 'join' | 'offer' | 'answer'; sdp?: string }

const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

export class Room {
  private readonly me = crypto.randomUUID();
  private readonly links = new Map<string, PeerLink>();
  private key!: CryptoKey;

  constructor(private readonly mailbox: Mailbox, private readonly ice: RTCIceServer[], private readonly events: {
    onPeer: (wire: Wire, link: PeerLink) => void;
    onError: (message: string) => void;
  }) {}

  /** Chaque membre déjà présent fait une offre au nouvel arrivant : maillage complet, sans hôte. */
  async join(code: string): Promise<void> {
    this.key = await roomKey(code);
    await this.mailbox.subscribe(
      (text) => void this.receive(text).catch((e: unknown) => this.events.onError(e instanceof Error ? e.message : String(e))),
      (e) => this.events.onError(e.message),
    );
    await this.post({ to: null, kind: 'join' });
  }

  async leave(): Promise<void> { await this.mailbox.close(); }

  private async receive(text: string): Promise<void> {
    const m = await this.open(text);
    if (!m || m.from === this.me || (m.to !== null && m.to !== this.me)) return;
    if (m.kind === 'join') {
      const link = this.link(m.from);
      await this.post({ to: m.from, kind: 'offer', sdp: (await link.offer()).sdp });
    } else if (m.kind === 'offer' && m.sdp) {
      await this.post({ to: m.from, kind: 'answer', sdp: (await this.link(m.from).answer({ type: 'offer', sdp: m.sdp })).sdp });
    } else if (m.kind === 'answer' && m.sdp) {
      await this.links.get(m.from)?.accept({ type: 'answer', sdp: m.sdp } satisfies Description);
    }
  }

  private link(peer: string): PeerLink {
    const link = new PeerLink(this.ice);
    this.links.set(peer, link);
    link.opened.then((wire) => this.events.onPeer(wire, link), (e: Error) => this.events.onError(e.message)).finally(() => this.links.delete(peer));
    return link;
  }

  private async post(m: Omit<Envelope, 'from'>): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, new TextEncoder().encode(JSON.stringify({ ...m, from: this.me }))));
    await this.mailbox.post(`fb1.${toB64(iv)}.${toB64(data)}`);
  }
  private async open(text: string): Promise<Envelope | null> {
    const [tag, iv, data] = text.trim().split('.');
    if (tag !== 'fb1' || !iv || !data) return null;
    try {
      const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const m = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, this.key, bytes(data)))) as Envelope;
      return typeof m.from === 'string' && ['join', 'offer', 'answer'].includes(m.kind) ? m : null;
    } catch { return null; } // Autre salon, ou message falsifié.
  }
}

/** Deux onglets du même navigateur. Utile pour essayer et pour les tests. */
export class TabMailbox implements Mailbox {
  private readonly channel: BroadcastChannel;
  constructor(topic: string) { this.channel = new BroadcastChannel(`freeband-room-${topic}`); }
  async post(text: string): Promise<void> { this.channel.postMessage(text); }
  async subscribe(onText: (t: string) => void): Promise<void> { this.channel.onmessage = (e) => { if (typeof e.data === 'string') onText(e.data); }; }
  async close(): Promise<void> { this.channel.close(); }
}

/** Notes d'un ticket confidentiel du dépôt partagé. Aucun service de plus : les membres du dépôt y ont déjà accès. */
export class GitLabMailbox implements Mailbox {
  private iid = 0;
  private lastSeen = 0;
  private readonly mine: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  constructor(private readonly api: GitLabApi, private readonly projectId: number, private readonly topic: string, private readonly pollMs = 3000) {}

  async subscribe(onText: (t: string) => void, onError: (e: Error) => void): Promise<void> {
    this.iid = await this.api.findOrCreateIssue(this.projectId, `FreeBand salon ${this.topic}`, 'Salon de connexion temporaire de FreeBand. Les messages sont chiffrés. Ce ticket peut être fermé après usage.');
    this.lastSeen = Math.max(0, ...(await this.api.listNotes(this.projectId, this.iid)).map((n) => n.id));
    let failures = 0;
    const poll = async () => {
      if (this.stopped) return;
      try {
        const fresh = (await this.api.listNotes(this.projectId, this.iid)).filter((n) => n.id > this.lastSeen).sort((a, b) => a.id - b.id);
        for (const n of fresh) { this.lastSeen = n.id; if (!this.mine.includes(n.id)) onText(n.body); }
        failures = 0;
      } catch (e) {
        if (++failures === 3) { onError(e instanceof Error ? e : new Error(String(e))); return; }
      }
      this.timer = setTimeout(() => void poll(), this.pollMs);
    };
    this.timer = setTimeout(() => void poll(), this.pollMs);
  }
  async post(text: string): Promise<void> { this.mine.push(await this.api.postNote(this.projectId, this.iid, text)); }
  /** Efface ses propres messages. Le ticket reste ouvert pour les autres membres du salon. */
  async close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.allSettled(this.mine.map((id) => this.api.deleteNote(this.projectId, this.iid, id)));
  }
}
