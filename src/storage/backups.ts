import { workspaceHash } from '../model/hash';
import type { Id, Sha256, Workspace } from '../model/schema';
import { parseAnnotations, parseProject } from '../model/validate';
import type { AssetStore } from './assets';
import { db } from './db';

/** Copie d'une musique, prise avant de quitter un salon ou de raccorder deux versions. */
export interface Backup { key: string; projectId: Id; name: string; at: number; reason: string; bytes: number }
interface BackupRecord extends Backup { hash: string; workspace: Workspace }
export interface RoomRecord {
  projectId: Id; code: string; via: 'relay' | 'gitlab';
  /** Vrai tant que la personne n'a pas quitté le salon elle-même. */
  open: boolean;
  /** Dernier état commun avec le salon : sert de base à la comparaison. */
  base: Workspace;
  at: number;
}

const MAX_COPIES = 5;

const mediaOf = (ws: Workspace): Map<Sha256, number> => {
  const out = new Map<Sha256, number>();
  for (const t of ws.project.tracks) for (const c of t.clips) if (c.kind === 'audio') out.set(c.asset, ws.project.assets[c.asset]?.size ?? 0);
  return out;
};

/** Copies à garder, de la plus récente à la plus ancienne. Un son présent dans plusieurs copies ne compte qu'une fois. */
export function keepWithin<T extends { workspace: Workspace }>(newestFirst: readonly T[], maxBytes: number): T[] {
  const seen = new Set<Sha256>(), kept: T[] = [];
  let total = 0;
  for (const r of newestFirst.slice(0, MAX_COPIES)) {
    total += JSON.stringify(r.workspace).length;
    for (const [sha, size] of mediaOf(r.workspace)) if (!seen.has(sha)) { seen.add(sha); total += size; }
    // La dernière copie reste toujours, même trop grosse.
    if (kept.length && total > maxBytes) break;
    kept.push(r);
  }
  return kept;
}

/** Empreintes citées par ce qui est enregistré sur l'appareil. */
async function referenced(): Promise<Set<Sha256>> {
  const used = new Set<Sha256>();
  for (const store of ['projects', 'snapshots', 'backups'] as const)
    for (const r of await db.all<{ workspace: Workspace }>(store)) for (const sha of Object.keys(r.workspace.project.assets)) used.add(sha);
  return used;
}

async function drop(records: readonly BackupRecord[], assets: AssetStore, inUse: ReadonlySet<Sha256>): Promise<void> {
  if (!records.length) return;
  for (const r of records) await db.delete('backups', r.key);
  // Seuls les sons de ces copies sont candidats, et seulement si plus rien ne les cite.
  const used = await referenced();
  for (const sha of new Set(records.flatMap((r) => [...mediaOf(r.workspace).keys()]))) if (!used.has(sha) && !inUse.has(sha)) await assets.delete(sha);
}

const records = async (projectId?: Id): Promise<BackupRecord[]> =>
  (await db.all<BackupRecord>('backups')).filter((r) => !projectId || r.projectId === projectId).sort((a, b) => b.at - a.at);

export const backups = {
  /** `inUse` : sons cités par l'état en mémoire, annulations comprises. Ils ne sont jamais effacés. */
  async save(ws: Workspace, reason: string, maxBytes: number, assets: AssetStore, inUse: ReadonlySet<Sha256>): Promise<void> {
    const hash = await workspaceHash(ws), projectId = ws.project.id, at = Date.now();
    const known = await records(projectId);
    // Rien n'a changé depuis la dernière copie : une seconde n'apporte rien.
    if (known[0]?.hash === hash) return;
    const bytes = [...mediaOf(ws).values()].reduce((a, b) => a + b, JSON.stringify(ws).length);
    const record: BackupRecord = { key: `${projectId}:${at}`, projectId, name: ws.project.name, at, reason, bytes, hash, workspace: ws };
    await db.put('backups', record.key, record);
    const all = [record, ...known], kept = new Set(keepWithin(all, maxBytes));
    await drop(all.filter((r) => !kept.has(r)), assets, inUse);
  },
  async list(): Promise<Backup[]> { return (await records()).map(({ key, projectId, name, at, reason, bytes }) => ({ key, projectId, name, at, reason, bytes })); },
  async load(key: string): Promise<Workspace | null> {
    const r = await db.get<BackupRecord>('backups', key);
    return r ? { project: parseProject(r.workspace.project), annotations: parseAnnotations(r.workspace.annotations) } : null;
  },
  async remove(key: string, assets: AssetStore, inUse: ReadonlySet<Sha256>): Promise<void> {
    const r = await db.get<BackupRecord>('backups', key);
    if (r) await drop([r], assets, inUse);
  },
};

export const rooms = {
  get: (projectId: Id): Promise<RoomRecord | undefined> => db.get<RoomRecord>('rooms', projectId),
  put: (r: RoomRecord): Promise<unknown> => db.put('rooms', r.projectId, r),
  async close(projectId: Id): Promise<void> { const r = await this.get(projectId); if (r) await this.put({ ...r, open: false }); },
};
