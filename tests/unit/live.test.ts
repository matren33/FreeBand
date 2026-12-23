import { afterEach, describe, expect, it } from 'vitest';
import * as cmd from '../../src/model/commands';
import { compareWorkspaces, resolveWorkspaces, type Choice } from '../../src/model/compare';
import { diffWorkspace } from '../../src/model/delta';
import { workspaceHash } from '../../src/model/hash';
import { applyLive, Replica, revert, share } from '../../src/model/live';
import type { Workspace } from '../../src/model/schema';
import { MemoryPartials } from '../../src/p2p/partials';
import { LiveRoom, type Link, type LiveApp, type Pace } from '../../src/p2p/live';
import { packet, packets, parseRelays } from '../../src/p2p/mqtt';
import { newRoomCode, roomSecrets, type Mailbox, type RoomSecrets } from '../../src/p2p/room';
import type { Wire } from '../../src/p2p/session';
import type { Description } from '../../src/p2p/webrtc';
import { MemoryStore } from '../../src/storage/assets';
import { keepWithin } from '../../src/storage/backups';
import { asset, audioClip, clone, midiClip, sample, track, workspace } from './helpers';

const on = (ws: Workspace, f: (p: Workspace['project']) => Workspace['project']): Workspace => ({ ...ws, project: f(ws.project) });
const volume = (ws: Workspace, id: string) => ws.project.tracks.find((t) => t.id === id)?.volumeDb;

describe('application des modifications', () => {
  it('garde les objets inchangés et applique le reste', () => {
    const a = workspace(), b = on(a, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -5 }));
    const next = applyLive(a, diffWorkspace(a, clone(b)));
    expect(next).toEqual(b);
    expect(next.project.tracks[1]).toBe(a.project.tracks[1]);
    expect(share(a, clone(a))).toBe(a);
  });
  it('saute une cible disparue et refuse un contenu invalide', () => {
    const a = workspace(), b = on(a, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -5 }));
    const gone = on(a, (p) => cmd.removeTrack(p, 'voix'));
    expect(applyLive(gone, diffWorkspace(a, b)).project.tracks).toHaveLength(1);
    expect(() => applyLive(a, [['set', ['project', 'tracks'], 'x']])).toThrow();
    expect(applyLive(a, [['set', ['project', 'id'], 'autre'], ['set', ['project', '__proto__', 'x'], 1], ['del', ['project', 'assets', 'a'.repeat(64)]]])).toBe(a);
  });
  it('ne garde qu\'un exemplaire d\'un clip déplacé par deux personnes', () => {
    const base = workspace({ ...sample(), tracks: [track('t1', 'audio', { clips: [audioClip('c1')] }), track('t2', 'audio'), track('t3', 'audio')] });
    const x = diffWorkspace(base, on(base, (p) => cmd.moveClip(p, 'c1', 0, 't2'))), y = diffWorkspace(base, on(base, (p) => cmd.moveClip(p, 'c1', 960, 't3')));
    const out = applyLive(applyLive(base, x), y).project.tracks.map((t) => t.clips.length);
    expect(out).toEqual([0, 0, 1]);
  });
  it('annule sa propre modification sans effacer celle d\'un autre', () => {
    const a = workspace(), b = on(a, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -5 }));
    const now = on(b, (p) => cmd.updateTrack(p, 'piano', { pan: 0.5 }));
    const undone = revert(now, b, a);
    expect(volume(undone, 'voix')).toBe(volume(a, 'voix'));
    expect(undone.project.tracks.find((t) => t.id === 'piano')!.pan).toBe(0.5);
  });
  it('affiche ses modifications en attente par-dessus l\'ordre de l\'hôte', () => {
    const r = new Replica(workspace());
    const mine = r.commit(on(r.view, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -5 })))!;
    const other = diffWorkspace(r.server, on(r.server, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -20, pan: 1 })));
    expect(volume(r.receive(other, null), 'voix')).toBe(-5);
    expect(r.view.project.tracks.find((t) => t.id === 'voix')!.pan).toBe(1);
    r.receive(mine.ops, mine.n);
    expect(r.settled).toBe(true);
    expect(r.view).toEqual(r.server);
  });
});

describe('comparaison de deux versions', () => {
  const base = workspace();
  const mine = on(base, (p) => cmd.addClip(cmd.updateTrack(p, 'voix', { volumeDb: -5 }), 'piano', midiClip('m2', { start: 9600 })));
  const room = on(base, (p) => cmd.updateClip({ ...cmd.updateTrack(p, 'voix', { volumeDb: -9 }), name: 'Refrain' }, 'm1', (c) => ({ ...c, start: 1920 })));
  it('décrit les écarts de chaque côté', () => {
    expect(compareWorkspaces(base, base, clone(base))).toEqual([]);
    const rows = compareWorkspaces(base, mine, room);
    expect(rows.map((r) => r.key).sort()).toEqual(['piano', 'settings', 'voix']);
    expect(rows.find((r) => r.key === 'voix')).toMatchObject({ mine: ['volume -5,0 dB'], room: ['volume -9,0 dB'] });
    expect(rows.find((r) => r.key === 'piano')).toMatchObject({ mine: ['1 clip ajouté (m2)'], room: ['1 clip déplacé'] });
    expect(rows.find((r) => r.key === 'settings')).toMatchObject({ mine: [], room: ['titre « Refrain »'] });
  });
  it('raccorde selon les choix', () => {
    const pick = (c: Record<string, Choice>) => resolveWorkspaces(base, mine, room, c).workspace;
    const both = pick({});
    expect(both.project.name).toBe('Refrain');
    expect(both.project.tracks.find((t) => t.id === 'piano')!.clips).toHaveLength(2);
    expect(volume(pick({ voix: 'mine' }), 'voix')).toBe(-5);
    expect(volume(pick({ voix: 'room' }), 'voix')).toBe(-9);
    expect(pick({ settings: 'mine' }).project.name).toBe('Test');
    expect(pick({ piano: 'room' }).project.tracks.find((t) => t.id === 'piano')!.clips).toHaveLength(1);
  });
  it('retire la piste parallèle quand un côté est choisi', () => {
    const cut = (name: string, at: number) => on(base, (p) => cmd.updateClip(p, 'c1', (c) => ({ ...c, name, start: at, gainDb: at / 960 })));
    const a = cut('A', 960), b = cut('B', 1920);
    expect(resolveWorkspaces(base, a, b, {}).workspace.project.tracks.length).toBe(3);
    const one = resolveWorkspaces(base, a, b, { voix: 'mine' });
    expect(one.workspace.project.tracks.length).toBe(2);
    expect(one.workspace.project.tracks.find((t) => t.id === 'voix')!.clips[0]!.name).toBe('A');
    expect(one.conflicts).toEqual([]);
  });
});

describe('copies de sécurité', () => {
  const copy = (sha: string, size: number) => ({ workspace: workspace({ ...sample(), assets: { [sha]: { ...asset(), size } }, tracks: [track('t', 'audio', { clips: [audioClip('c', { asset: sha })] })] }) });
  it('borne la place prise par musique, sans compter deux fois un même son', () => {
    const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
    expect(keepWithin([copy(a, 4e6), copy(a, 4e6), copy(b, 4e6), copy(c, 4e6)], 10e6)).toHaveLength(3);
    expect(keepWithin([copy(a, 40e6), copy(b, 1)], 10e6)).toHaveLength(1);
    expect(keepWithin(Array.from({ length: 9 }, () => copy(a, 1)), 10e6)).toHaveLength(5);
  });
});

describe('relais MQTT', () => {
  it('recompose des paquets coupés', () => {
    const body = Uint8Array.from({ length: 300 }, (_, i) => i & 255), p = packet(0x30, body);
    expect(p[1]).toBe(300 % 128 | 128);
    const first = packets(p.slice(0, 100));
    expect(first.list).toHaveLength(0);
    const all = new Uint8Array([...first.rest, ...p.slice(100), ...packet(0xc0, [])]);
    const { list, rest } = packets(all);
    expect(list.map((x) => [x.type, x.body.length])).toEqual([[3, 300], [12, 0]]);
    expect(rest.length).toBe(0);
  });
  it('n\'accepte que des relais chiffrés', () => {
    expect(parseRelays('wss://a.example/mqtt\n wss://b.example:8084/mqtt')).toHaveLength(2);
    expect(() => parseRelays('ws://a.example/mqtt')).toThrow(/wss/);
    expect(() => parseRelays('')).toThrow();
  });
});

/* ------------------------------------------------------------------ salon */

class Hub {
  boxes = new Set<(t: string) => void>();
  wires = new Map<string, { a: Wire; host: FakeLink }>();
}
class FakeMailbox implements Mailbox {
  connected = false;
  onreconnect: (() => void) | null = null;
  private on: ((t: string) => void) | null = null;
  constructor(private readonly hub: Hub) {}
  async post(t: string): Promise<void> { if (this.connected) for (const b of this.hub.boxes) if (b !== this.on) setTimeout(() => b(t), 1); }
  async subscribe(on: (t: string) => void): Promise<void> { this.on = on; this.hub.boxes.add(on); this.connected = true; }
  async close(): Promise<void> { this.connected = false; if (this.on) this.hub.boxes.delete(this.on); }
}
let links = 0;
class FakeLink implements Link {
  opened: Promise<Wire>;
  open!: (w: Wire) => void;
  constructor(private readonly hub: Hub, private readonly cuts: (() => void)[]) { this.opened = new Promise((r) => { this.open = r; }); }
  async offer(): Promise<Description> { const sdp = `s${++links}`; this.hub.wires.set(sdp, { a: null as unknown as Wire, host: this }); return { type: 'offer', sdp }; }
  async answer(o: Description): Promise<Description> {
    const { host } = this.hub.wires.get(o.sdp)!;
    let cut = false;
    const make = (): Wire => ({ send: () => undefined, drain: () => new Promise((r) => setTimeout(r, 0)), close: () => { setTimeout(stop, 2); }, onmessage: null, onclose: null });
    const a = make(), b = make();
    const stop = () => { if (cut) return; cut = true; a.onclose?.(); b.onclose?.(); };
    a.send = (d) => { setTimeout(() => { if (!cut) b.onmessage?.(d); }, 1); };
    b.send = (d) => { setTimeout(() => { if (!cut) a.onmessage?.(d); }, 1); };
    // Coupure brutale : plus rien ne passe et personne n'est prévenu.
    this.cuts.push(() => { cut = true; }); host.cuts.push(() => { cut = true; });
    host.open(a); this.open(b);
    return { type: 'answer', sdp: o.sdp };
  }
  async accept(): Promise<void> { /* ouvert par la réponse */ }
  cancel(): void { /* rien à libérer */ }
}

const FAST: Partial<Pace> = { tick: 10, seek: 25, lost: 200, takeover: 120, join: 300, here: 100, check: 40, edit: 3, pointer: 3 };
const rooms: LiveRoom[] = [];
afterEach(async () => { await Promise.all(rooms.splice(0).map((r) => r.leave())); });

let secrets: RoomSecrets;
async function person(hub: Hub, name: string, ws: Workspace, o: { max?: number; maxBytes?: number; store?: MemoryStore; reconcile?: LiveApp['reconcile'] } = {}) {
  secrets ??= await roomSecrets(newRoomCode());
  const store = o.store ?? new MemoryStore(), cuts: (() => void)[] = [], notices: string[] = [], backups: string[] = [];
  const box = new FakeMailbox(hub);
  const me = {
    base: null as Workspace | null,
    ws, store, notices, backups, box, room: null as unknown as LiveRoom,
    edit(f: (p: Workspace['project']) => Workspace['project']) { me.ws = on(me.ws, f); me.room.changed(); },
    /** Coupe toutes les connexions et le rendez-vous, sans prévenir. */
    drop() { cuts.splice(0).forEach((c) => c()); },
  };
  me.room = new LiveRoom(secrets, box, {
    assets: store, partials: new MemoryPartials(), name: () => name, person: () => `per_${name}`, workspace: () => me.ws, show: (w) => { me.ws = w; },
    // Même règle que le studio : local inchangé depuis la base, on prend le salon ; sinon, fusion.
    reconcile: o.reconcile ?? (async (room) => (!me.base || (await same({ ws: me.ws }, { ws: me.base })) ? room() : resolveWorkspaces(me.base, me.ws, room(), {}).workspace)), backup: async (r) => { backups.push(r); }, persist: (w) => { me.base = w; },
    onChange: () => undefined, onPresence: () => undefined, onProgress: () => undefined, onAsset: () => undefined, onNotice: (_, t) => { notices.push(t); },
  }, { connect: () => new FakeLink(hub, cuts), maxMembers: o.max ?? 6, maxBytes: o.maxBytes ?? 1e9, pace: FAST });
  rooms.push(me.room);
  return me;
}
const until = async (ok: () => boolean | Promise<boolean>, ms = 4000) => {
  for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) throw new Error('délai dépassé'); await new Promise((r) => setTimeout(r, 5)); }
};
const same = async (...list: { ws: Workspace }[]) => new Set(await Promise.all(list.map((x) => workspaceHash(x.ws)))).size === 1;

describe('salon en direct', () => {
  it('converge quand trois personnes modifient en même temps', async () => {
    const hub = new Hub();
    const a = await person(hub, 'Alix', workspace()), b = await person(hub, 'Bo', workspace()), c = await person(hub, 'Cam', workspace());
    await a.room.start('create');
    await Promise.all([b.room.start('join'), c.room.start('join')]);
    await until(() => [a, b, c].every((x) => x.room.members.length === 3));
    expect(new Set(a.room.members.map((m) => m.color)).size).toBe(3);
    let n = 0;
    for (let i = 0; i < 40; i++) {
      for (const [k, who] of [a, b, c].entries()) {
        who.edit((p) => cmd.updateTrack(p, i % 2 ? 'voix' : 'piano', { volumeDb: -((i * 7 + k * 3) % 40) }));
        if (i % 5 === k) who.edit((p) => cmd.addClip(p, 'piano', midiClip(`x${n++}`, { start: i * 960 })));
        if (i === 20 + k) who.edit((p) => cmd.updateClip(p, 'm1', (q) => ({ ...q, start: k * 960 })));
      }
      await new Promise((r) => setTimeout(r, i % 4));
    }
    await until(() => same(a, b, c));
    await new Promise((r) => setTimeout(r, 60));
    expect(await same(a, b, c)).toBe(true);
    expect(a.ws.project.tracks.find((t) => t.id === 'piano')!.clips.length).toBe(1 + n);
    expect([...a.notices, ...b.notices, ...c.notices].filter((x) => !/rejoint/.test(x))).toEqual([]);
  });

  it('fait suivre un son d\'un invité à l\'autre, et refuse au-delà de la limite', async () => {
    const hub = new Hub();
    const a = await person(hub, 'A', workspace(), { maxBytes: 200_000 }), b = await person(hub, 'B', workspace()), c = await person(hub, 'C', workspace());
    await a.room.start('create'); await b.room.start('join'); await c.room.start('join');
    const add = async (size: number, id: string) => {
      const sha = await b.store.put(Uint8Array.from({ length: size }, (_, i) => (i * 13 + size) & 255));
      b.edit((p) => cmd.addClip({ ...p, assets: { ...p.assets, [sha]: { ...asset(`${id}.wav`), size } } }, 'voix', audioClip(id, { asset: sha, start: 99999 })));
      return sha;
    };
    const sha = await add(150_000, 'ok');
    await until(async () => await a.store.has(sha) && await c.store.has(sha));
    expect(c.ws.project.tracks.find((t) => t.id === 'voix')!.clips.some((x) => x.id === 'ok')).toBe(true);
    await add(90_000, 'trop');
    await until(() => b.notices.some((t) => /limite/.test(t)));
    await until(() => same(a, b, c));
    expect(b.ws.project.tracks.find((t) => t.id === 'voix')!.clips.some((x) => x.id === 'trop')).toBe(false);
  });

  it('montre curseur et activité, et retire ceux qui partent', async () => {
    const hub = new Hub();
    const a = await person(hub, 'A', workspace()), b = await person(hub, 'B', workspace()), c = await person(hub, 'C', workspace());
    await a.room.start('create'); await b.room.start('join'); await c.room.start('join');
    b.room.point({ at: { in: 'arrange', id: 'voix', tick: 480, y: 0.5 }, clips: ['c1'], doing: 'move', on: 'voix' });
    await until(() => [a, c].every((x) => x.room.presence.get(b.room.me)?.doing === 'move'));
    expect(c.room.presence.get(b.room.me)!.at).toEqual({ in: 'arrange', id: 'voix', tick: 480, y: 0.5 });
    await b.room.leave();
    expect(b.backups).toEqual(['Sortie du salon']);
    await until(() => a.room.members.length === 2 && !c.room.presence.has(b.room.me));
  });

  it('refuse une personne de trop et un code sans salon', async () => {
    const hub = new Hub();
    const alone = await person(hub, 'X', workspace());
    await expect(alone.room.start('join')).rejects.toThrow(/Aucun salon/);
    const a = await person(hub, 'A', workspace(), { max: 2 }), b = await person(hub, 'B', workspace()), c = await person(hub, 'C', workspace());
    await a.room.start('create'); await b.room.start('join');
    await expect(c.room.start('join')).rejects.toThrow(/complet/);
  });

  it('continue avec un nouvel hôte, départ annoncé ou panne', async () => {
    const hub = new Hub();
    const all = [];
    for (const n of ['A', 'B', 'C', 'D']) all.push(await person(hub, n, workspace()));
    const [a, b, c, d] = all as [typeof all[0], typeof all[0], typeof all[0], typeof all[0]];
    await a!.room.start('create');
    for (const x of [b, c, d]) await x!.room.start('join');
    await a!.room.leave();
    await until(() => [b, c, d].every((x) => x!.room.active && x!.room.members.length === 3));
    expect([b, c, d].filter((x) => x!.room.phase === 'host')).toHaveLength(1);
    const host = [b, c, d].find((x) => x!.room.phase === 'host')!, left = [b, c, d].filter((x) => x !== host);
    host.drop();
    host.box.connected = false; await host.box.close();
    left[0]!.edit((p) => cmd.updateTrack(p, 'voix', { volumeDb: -3 }));
    await until(() => left.every((x) => x!.room.active && x!.room.members.length === 2), 8000);
    expect(left.filter((x) => x!.room.phase === 'host')).toHaveLength(1);
    expect(left.every((x) => x!.backups.includes('Connexion perdue'))).toBe(true);
    left[1]!.edit((p) => cmd.updateTrack(p, 'piano', { volumeDb: -4 }));
    await until(() => same(left[0]!, left[1]!));
  }, 15000);

  it('ne garde qu\'un hôte quand deux personnes ouvrent le même code', async () => {
    const hub = new Hub();
    const a = await person(hub, 'A', workspace()), b = await person(hub, 'B', workspace());
    await Promise.all([a.room.start('create'), b.room.start('create')]);
    await until(() => a.room.members.length === 2 && b.room.members.length === 2);
    expect([a, b].filter((x) => x.room.phase === 'host')).toHaveLength(1);
  });

  it('garde le travail d\'un hôte isolé quand il retrouve les autres', async () => {
    const hub = new Hub();
    const a = await person(hub, 'A', workspace()), b = await person(hub, 'B', workspace()), c = await person(hub, 'C', workspace());
    await a.room.start('create'); await b.room.start('join'); await c.room.start('join');
    await until(() => !!a.base && !!b.base && !!c.base);
    // L'hôte est coupé, mais ne le sait pas encore : son rendez-vous paraît ouvert.
    hub.boxes.delete((a.box as unknown as { on: (t: string) => void }).on);
    a.box.post = async () => undefined;
    a.drop();
    a.edit((p) => cmd.updateTrack(p, 'voix', { volumeDb: -11 }));
    await until(() => [b, c].every((x) => x.room.active && x.room.members.length === 2));
    b.edit((p) => cmd.updateTrack(p, 'piano', { volumeDb: -12 }));
    await until(() => a.room.members.length === 1);
    a.edit((p) => cmd.updateTrack(p, 'voix', { pan: 0.5 }));
    delete (a.box as Partial<FakeMailbox>).post;
    hub.boxes.add((a.box as unknown as { on: (t: string) => void }).on);
    await until(() => [a, b, c].every((x) => x.room.active && x.room.members.length === 3));
    await until(() => same(a, b, c));
    expect([volume(b.ws, 'voix'), volume(b.ws, 'piano'), b.ws.project.tracks.find((t) => t.id === 'voix')!.pan]).toEqual([-11, -12, 0.5]);
    expect(a.backups).toContain('Connexion perdue');
  });

  it('envoie la version raccordée au retour', async () => {
    const hub = new Hub();
    const base = workspace();
    const a = await person(hub, 'A', on(base, (p) => cmd.updateTrack(p, 'piano', { volumeDb: -7 })));
    const local = on(base, (p) => cmd.updateTrack(p, 'voix', { volumeDb: -8 }));
    let release!: () => void;
    const wait = new Promise<void>((r) => { release = r; });
    const b = await person(hub, 'B', local, { reconcile: async (room) => { await wait; return resolveWorkspaces(base, local, room(), {}).workspace; } });
    await a.room.start('create');
    const joining = b.room.start('resume');
    await until(() => b.room.phase === 'comparing');
    // Une modification faite pendant la comparaison n'est pas perdue.
    a.edit((p) => cmd.updateTrack(p, 'piano', { pan: 0.25 }));
    await new Promise((r) => setTimeout(r, 30));
    release();
    await joining;
    await until(() => same(a, b));
    expect([volume(a.ws, 'voix'), volume(a.ws, 'piano')]).toEqual([-8, -7]);
    expect(a.ws.project.tracks.find((t) => t.id === 'piano')!.pan).toBe(0.25);
  });
});
