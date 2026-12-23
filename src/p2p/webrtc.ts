import { strFromU8, strToU8, deflateSync, inflateSync } from 'fflate';
import { HIGH_WATER } from './protocol';
import type { Wire } from './session';

/** STUN public par défaut. Aucun TURN : il faut un serveur, donc c'est à l'utilisateur de le fournir. */
export const DEFAULT_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];

export function parseIceServers(text: string): RTCIceServer[] {
  const v: unknown = JSON.parse(text);
  if (!Array.isArray(v) || v.length > 10) throw new Error('Liste de serveurs ICE attendue');
  return v.map((raw): RTCIceServer => {
    const s = raw as Record<string, unknown>;
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]) as unknown[];
    if (!urls.length || urls.some((u) => typeof u !== 'string' || !/^(stun|stuns|turn|turns):[^\s]+$/.test(u))) throw new Error('Adresse ICE invalide : stun: ou turn: attendu');
    return {
      urls: urls as string[],
      ...(typeof s.username === 'string' ? { username: s.username } : {}),
      ...(typeof s.credential === 'string' ? { credential: s.credential } : {}),
    };
  });
}

class ChannelWire implements Wire {
  onmessage: Wire['onmessage'] = null;
  onclose: Wire['onclose'] = null;
  private closed = false;
  constructor(private readonly pc: RTCPeerConnection, private readonly channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = HIGH_WATER / 4;
    channel.onmessage = (e) => this.onmessage?.(e.data as string | ArrayBuffer);
    channel.onclose = () => this.finish();
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.finish(); });
  }
  send(data: string | ArrayBuffer): void { if (this.channel.readyState === 'open') this.channel.send(data as string); }
  async drain(): Promise<void> {
    if (this.channel.bufferedAmount < HIGH_WATER || this.closed) return;
    await new Promise<void>((resolve) => {
      const done = () => { this.channel.removeEventListener('bufferedamountlow', done); this.channel.removeEventListener('close', done); resolve(); };
      this.channel.addEventListener('bufferedamountlow', done);
      this.channel.addEventListener('close', done);
    });
  }
  close(): void { setTimeout(() => { this.channel.close(); this.pc.close(); this.finish(); }, 50); }
  private finish(): void { if (this.closed) return; this.closed = true; this.pc.close(); this.onclose?.(); }
}

export interface Description { type: 'offer' | 'answer'; sdp: string }

const GATHER_MS = 5000;
const CONNECT_MS = 30_000;

/** Une connexion, ICE non incrémental : une offre, une réponse, donc copiables à la main. */
export class PeerLink {
  private readonly pc: RTCPeerConnection;
  /** Canal ouvert et prêt. */
  readonly opened: Promise<Wire>;
  private open!: (w: Wire) => void;
  private fail!: (e: Error) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(ice: RTCIceServer[]) {
    this.pc = new RTCPeerConnection({ iceServers: ice });
    this.opened = new Promise((resolve, reject) => { this.open = resolve; this.fail = reject; });
    this.opened.catch(() => undefined);
    this.pc.ondatachannel = ({ channel }) => this.attach(channel);
    this.pc.addEventListener('connectionstatechange', () => { if (this.pc.connectionState === 'failed') this.fail(new Error(NAT_HELP)); });
  }

  async offer(): Promise<Description> {
    this.attach(this.pc.createDataChannel('freeband', { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    return this.gathered();
  }
  async answer(offer: Description): Promise<Description> {
    if (offer.type !== 'offer') throw new Error('Ce code est une réponse, pas une invitation.');
    await this.pc.setRemoteDescription(offer);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    // Le pair doit encore recevoir la réponse, parfois à la main : pas de délai ici.
    return this.gathered();
  }
  async accept(answer: Description): Promise<void> {
    if (answer.type !== 'answer') throw new Error('Ce code est une invitation, pas une réponse.');
    await this.pc.setRemoteDescription(answer);
    this.timer = setTimeout(() => this.fail(new Error(NAT_HELP)), CONNECT_MS);
  }

  /** Six chiffres identiques des deux côtés si personne n'a remplacé les codes en route. */
  async safetyNumber(): Promise<string> {
    // Le canal peut s'ouvrir juste avant que `setRemoteDescription` se termine : sans cette attente,
    // une empreinte manque et les deux côtés affichent des codes différents sans qu'il y ait d'attaque.
    if (this.pc.signalingState !== 'stable') {
      await new Promise<void>((resolve) => {
        const check = () => { if (this.pc.signalingState === 'have-local-offer') return; this.pc.removeEventListener('signalingstatechange', check); resolve(); };
        this.pc.addEventListener('signalingstatechange', check);
      });
    }
    const prints = [this.pc.localDescription?.sdp, this.pc.remoteDescription?.sdp].map((s) => /a=fingerprint:\S+ (\S+)/.exec(s ?? '')?.[1] ?? '');
    if (prints.some((x) => !x)) throw new Error('Empreinte de chiffrement absente : connexion refusée.');
    const d = new DataView(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prints.sort().join('|'))));
    const n = String(d.getUint32(0) % 1_000_000).padStart(6, '0');
    return `${n.slice(0, 3)} ${n.slice(3)}`;
  }

  cancel(): void { clearTimeout(this.timer); this.fail(new Error('Connexion annulée')); this.pc.close(); }

  private attach(channel: RTCDataChannel): void {
    const wire = new ChannelWire(this.pc, channel);
    const ready = () => { clearTimeout(this.timer); this.open(wire); };
    if (channel.readyState === 'open') ready(); else channel.onopen = ready;
  }

  private async gathered(): Promise<Description> {
    if (this.pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, GATHER_MS);
        this.pc.addEventListener('icegatheringstatechange', () => { if (this.pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } });
      });
    }
    const d = this.pc.localDescription!;
    return { type: d.type as 'offer' | 'answer', sdp: d.sdp };
  }
}

const NAT_HELP = 'Connexion directe impossible : un pare-feu ou un NAT la bloque. Ajoutez un serveur TURN dans les réglages, ou passez par GitLab.';

/* Codes à copier-coller : JSON compressé puis base64url. */

export function encodeDescription(d: Description): string {
  const bytes = deflateSync(strToU8(JSON.stringify([d.type === 'offer' ? 'o' : 'a', d.sdp])), { level: 9 });
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeDescription(code: string): Description {
  try {
    const clean = code.replace(/\s+/g, '');
    if (clean.length > 20_000) throw new Error('trop long');
    const raw = Uint8Array.from(atob(clean.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const [kind, sdp] = JSON.parse(strFromU8(inflateSync(raw, { out: new Uint8Array(256 * 1024) }))) as [string, string];
    if ((kind !== 'o' && kind !== 'a') || typeof sdp !== 'string' || !sdp.startsWith('v=0')) throw new Error('forme');
    return { type: kind === 'o' ? 'offer' : 'answer', sdp };
  } catch { throw new Error('Code illisible. Copiez-le en entier, puis réessayez.'); }
}
