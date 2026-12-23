import type { GitLabApi } from '../gitlab/api';

/**
 * Rendez-vous d'un salon : échange des offres et réponses WebRTC par une « boîte aux lettres ».
 * La boîte ne voit que du texte chiffré avec le code du salon : un SDP contient des adresses IP.
 * Le chiffrement est authentifié, donc seul quelqu'un qui connaît le code peut proposer une connexion.
 */
export interface Mailbox {
  /** Faux pendant une coupure du service. */
  readonly connected: boolean;
  onreconnect: (() => void) | null;
  post(text: string): Promise<void>;
  /** Livre les messages postés APRÈS l'abonnement. */
  subscribe(onText: (text: string) => void, onError: (e: Error) => void): Promise<void>;
  close(): Promise<void>;
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** 12 caractères et deux tirets, environ 59 bits. */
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

export interface RoomSecrets { key: CryptoKey; topic: string }

/** Clé et nom public du salon. Les deux passent par PBKDF2 : le nom ne donne pas de raccourci pour deviner le code. */
export async function roomSecrets(code: string): Promise<RoomSecrets> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(cleanRoomCode(code)), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('freeband-room-v2'), iterations: 300_000 }, base, 384));
  return {
    key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
    topic: [...bits.slice(32)].map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

/**
 * - `seek` : je cherche l'hôte. - `offer` / `answer` : connexion WebRTC.
 * - `here` : je suis l'hôte, avec `n` membres. - `full` : plus de place.
 */
export interface Signal { from: string; to: string | null; kind: 'seek' | 'offer' | 'answer' | 'here' | 'full'; sdp?: string; n?: number }
const KINDS = new Set(['seek', 'offer', 'answer', 'here', 'full']);

const toB64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function sealSignal(key: CryptoKey, m: Signal): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(m))));
  return `fb2.${toB64(iv)}.${toB64(data)}`;
}
/** `null` : autre salon, ou message falsifié. */
export async function openSignal(key: CryptoKey, text: string): Promise<Signal | null> {
  const [tag, iv, data] = text.trim().split('.');
  if (tag !== 'fb2' || !iv || !data) return null;
  try {
    const m = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(data)))) as Signal;
    return typeof m.from === 'string' && m.from.length <= 64 && KINDS.has(m.kind) && (m.sdp === undefined || typeof m.sdp === 'string') ? m : null;
  } catch { return null; }
}

/** Notes d'un ticket confidentiel du dépôt partagé. Aucun service de plus : les membres du dépôt y ont déjà accès. */
export class GitLabMailbox implements Mailbox {
  onreconnect: (() => void) | null = null;
  get connected(): boolean { return !this.stopped; }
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
