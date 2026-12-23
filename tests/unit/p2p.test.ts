import { describe, expect, it } from 'vitest';
import { updateTrack } from '../../src/model/commands';
import { workspaceHash } from '../../src/model/hash';
import { mergeWorkspaces } from '../../src/model/merge';
import type { Workspace } from '../../src/model/schema';
import { MemoryPartials, SEGMENT_BYTES } from '../../src/p2p/partials';
import { decodeChunk, parseMessage } from '../../src/p2p/protocol';
import { cleanRoomCode, newRoomCode, openSignal, roomSecrets, sealSignal } from '../../src/p2p/room';
import { PeerSession, type IncomingDraft, type Wire } from '../../src/p2p/session';
import { decodeDescription, encodeDescription, parseIceServers } from '../../src/p2p/webrtc';
import { MemoryStore } from '../../src/storage/assets';
import { asset, audioClip, clone, sample } from './helpers';

/** Deux canaux reliés en mémoire, avec altération possible des trames. */
function wires(tamper: (data: string | ArrayBuffer) => string | ArrayBuffer | null = (d) => d): [Wire, Wire, () => void] {
  let cut = false;
  const make = (): Wire => ({ send: () => undefined, drain: () => new Promise((r) => setTimeout(r, 0)), close: () => undefined, onmessage: null, onclose: null });
  const a = make(), b = make();
  const link = (from: Wire, to: Wire) => { from.send = (d) => { const x = tamper(d); if (x !== null && !cut) queueMicrotask(() => { if (!cut) to.onmessage?.(x); }); }; };
  link(a, b); link(b, a);
  return [a, b, () => { cut = true; a.onclose?.(); b.onclose?.(); }];
}

function peer(name: string, ws: Workspace, store = new MemoryStore(), partials = new MemoryPartials(), saved = new Map<string, Workspace>()) {
  const drafts: IncomingDraft[] = [], errors: string[] = [], acks: string[] = [];
  let wake: (() => void)[] = [];
  const notify = () => { wake.forEach((w) => w()); wake = []; };
  const state = { ws, store, partials, saved, drafts, errors, acks,
    until: async (ok: () => boolean) => { while (!ok()) await new Promise<void>((r) => { wake.push(r); setTimeout(r, 20); }); },
    connect: (wire: Wire, stall?: number) => new PeerSession(wire, {
      name, assets: store, partials, workspace: () => state.ws,
      snapshotHashes: async () => [...saved.keys()].reverse(),
      snapshot: async (h) => saved.get(h) ?? null,
      saveSnapshot: async (w) => { const h = await workspaceHash(w); saved.delete(h); saved.set(h, clone(w)); return h; },
      onReady: notify, onDraft: (d) => { drafts.push(d); notify(); }, onAnnotation: notify, onProgress: () => undefined,
      onAck: (h) => { acks.push(h); notify(); }, onError: (e) => { errors.push(e); notify(); }, onClose: notify,
    }, stall),
  };
  return state;
}

async function withAudio(store: MemoryStore, size: number): Promise<{ ws: Workspace; sha: string }> {
  const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) & 255);
  const sha = await store.put(bytes);
  const p = sample();
  p.assets = { [sha]: { ...asset(), size } };
  p.tracks[0]!.clips = [audioClip('c1', { asset: sha })];
  return { ws: { project: p, annotations: {} }, sha };
}

describe('session P2P', () => {
  it('transfère un brouillon et ses médias, puis passe au delta', async () => {
    const a = peer('Alix', { project: sample(), annotations: {} });
    const { ws, sha } = await withAudio(a.store, SEGMENT_BYTES * 2 + 12345);
    a.ws = ws;
    const b = peer('Bo', { project: { ...sample(), assets: {}, tracks: [] }, annotations: {} });
    const [wa, wb] = wires();
    const sa = a.connect(wa), sb = b.connect(wb);
    await Promise.all([sa.start(), sb.start()]);
    await a.until(() => sa.ready && sb.ready);

    const first = await sa.sendDraft('Couplet');
    expect(first.delta).toBe(false);
    await b.until(() => b.drafts.length === 1);
    expect(b.drafts[0]).toMatchObject({ from: 'Alix', label: 'Couplet', missing: [], base: null });
    expect(await b.store.has(sha)).toBe(true);

    b.ws = mergeWorkspaces(null, b.ws, b.drafts[0]!.workspace).workspace;
    await sb.acknowledge(b.drafts[0]!);
    await a.until(() => a.acks.length === 1);

    a.ws = { ...a.ws, project: updateTrack(a.ws.project, 'voix', { volumeDb: -5 }) };
    const second = await sa.sendDraft('');
    expect(second.delta).toBe(true);
    expect(second.bytes).toBeLessThan(first.bytes / 5);
    await b.until(() => b.drafts.length === 2);
    expect(await workspaceHash(b.drafts[1]!.workspace)).toBe(await workspaceHash(a.ws));
    expect(b.drafts[1]!.base).not.toBeNull();
    expect([...a.errors, ...b.errors]).toEqual([]);
  });

  it('reprend au dernier segment complet après une coupure', async () => {
    const a = peer('A', { project: sample(), annotations: {} });
    const { ws, sha } = await withAudio(a.store, SEGMENT_BYTES * 4);
    a.ws = ws;
    const b = peer('B', { project: sample(), annotations: {} });
    let binary = 0;
    let cut = () => undefined as void;
    const [wa, wb, stop] = wires((d) => { if (typeof d !== 'string' && ++binary === 64 * 2 + 10) cut(); return d; });
    cut = stop;
    const s1 = a.connect(wa), s2 = b.connect(wb);
    await Promise.all([s1.start(), s2.start()]);
    await a.until(() => s1.ready && s2.ready);
    await s1.sendDraft('');
    await b.until(() => !s2.ready);
    await new Promise((r) => setTimeout(r, 20));
    expect((await b.partials.load(sha)).length).toBe(2);
    expect(b.drafts).toHaveLength(0);

    const offsets: number[] = [];
    const [xa, xb] = wires((d) => { if (typeof d === 'string') { const m = parseMessage(d); if (m?.type === 'want' && m.sha256 === sha) offsets.push(m.offset); } return d; });
    const t1 = a.connect(xa), t2 = b.connect(xb);
    await Promise.all([t1.start(), t2.start()]);
    await a.until(() => t1.ready && t2.ready);
    await t1.sendDraft('');
    await b.until(() => b.drafts.length === 1);
    expect(offsets).toEqual([SEGMENT_BYTES * 2]);
    expect(await b.store.has(sha)).toBe(true);
    expect(await b.partials.load(sha)).toEqual([]);
  });

  it('détecte un média corrompu, réessaie une fois et finit par réussir', async () => {
    const a = peer('A', { project: sample(), annotations: {} });
    const { ws, sha } = await withAudio(a.store, 40000);
    a.ws = ws;
    const b = peer('B', { project: sample(), annotations: {} });
    let bad = 0;
    const [wa, wb] = wires((d) => {
      if (typeof d === 'string' || d.byteLength < 10000 || bad++) return d;
      const copy = d.slice(0); new Uint8Array(copy)[500]! ^= 1; return copy;
    });
    const s1 = a.connect(wa), s2 = b.connect(wb);
    await Promise.all([s1.start(), s2.start()]);
    await a.until(() => s1.ready && s2.ready);
    await s1.sendDraft('');
    await b.until(() => b.drafts.length === 1);
    expect(bad).toBeGreaterThan(3);
    expect(b.drafts[0]!.missing).toEqual([]);
    expect(await b.store.has(sha)).toBe(true);
  });

  it('ne livre pas un contenu qui n\'a pas été proposé', async () => {
    const a = peer('A', { project: sample(), annotations: {} });
    const secret = await a.store.put(new Uint8Array(100));
    const seen: string[] = [];
    const [wa, wb] = wires((d) => { if (typeof d === 'string') seen.push(d); return d; });
    const s1 = a.connect(wa), s2 = peer('B', a.ws).connect(wb);
    await Promise.all([s1.start(), s2.start()]);
    await a.until(() => s1.ready);
    wb.send(JSON.stringify({ type: 'want', id: 1, sha256: secret, offset: 0 }));
    await a.until(() => seen.some((s) => s.includes('refuse')));
  });
});

describe('protocole et signalisation', () => {
  it('ignore les trames mal formées', () => {
    for (const t of ['', '{', 'null', '{"type":"want","id":1}', '{"type":"want","id":1,"sha256":"' + 'a'.repeat(64) + '","offset":3}', '{"type":"eval"}']) expect(parseMessage(t)).toBeNull();
    expect(decodeChunk(new ArrayBuffer(4))).toBeNull();
    expect(decodeChunk(new ArrayBuffer(20000))).toBeNull();
  });
  it('relit un code d\'invitation et refuse un code abîmé', () => {
    const d = { type: 'offer' as const, sdp: `v=0\r\n${'a=candidate:1 1 udp 1 192.0.2.1 9 typ host\r\n'.repeat(8)}` };
    const code = encodeDescription(d);
    expect(decodeDescription(` ${code.slice(0, 20)}\n${code.slice(20)}`)).toEqual(d);
    expect(() => decodeDescription(code.slice(0, -9))).toThrow(/illisible/);
  });
  it('valide les serveurs ICE et les codes de salon', async () => {
    expect(parseIceServers('[{"urls":"turn:t.example:3478","username":"u","credential":"c"}]')).toHaveLength(1);
    expect(() => parseIceServers('[{"urls":"https://x"}]')).toThrow();
    const code = newRoomCode();
    expect(code).toMatch(/^\w{4}-\w{4}-\w{4}$/);
    const a = await roomSecrets(code), b = await roomSecrets(code.toUpperCase().replaceAll('-', ' ')), other = await roomSecrets(newRoomCode());
    expect(a.topic).toBe(b.topic);
    expect(a.topic).not.toBe(other.topic);
    const text = await sealSignal(a.key, { from: 'x', to: null, kind: 'seek' });
    expect(await openSignal(b.key, text)).toMatchObject({ from: 'x', kind: 'seek' });
    expect(await openSignal(other.key, text)).toBeNull();
    expect(() => cleanRoomCode('abc')).toThrow();
  });
});
