import { workspaceHash } from '../model/hash';
import type { Id, Workspace } from '../model/schema';
import { parseAnnotations, parseProject } from '../model/validate';
import { db } from './db';

export interface ProjectEntry { id: Id; name: string; updatedAt: number }
interface ProjectRecord extends ProjectEntry { workspace: Workspace }
interface SnapshotRecord { hash: string; projectId: Id; at: number; workspace: Workspace }

const MAX_SNAPSHOTS = 24;

const check = (ws: Workspace): Workspace => ({ project: parseProject(ws.project), annotations: parseAnnotations(ws.annotations) });

export const projects = {
  async save(ws: Workspace): Promise<void> {
    const { id, name } = ws.project;
    await db.put('projects', id, { id, name, updatedAt: Date.now(), workspace: ws } satisfies ProjectRecord);
  },
  async load(id: Id): Promise<Workspace | null> {
    const r = await db.get<ProjectRecord>('projects', id);
    return r ? check(r.workspace) : null;
  },
  async list(): Promise<ProjectEntry[]> {
    const all = await db.all<ProjectRecord>('projects');
    return all.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async remove(id: Id): Promise<void> {
    await db.delete('projects', id);
    await db.delete('links', id);
    await db.delete('rooms', id);
    for (const s of await db.all<SnapshotRecord>('snapshots')) if (s.projectId === id) await db.delete('snapshots', s.hash);
  },
};

/**
 * États partagés avec un autre dépôt ou un autre pair.
 * Le plus récent état connu des deux côtés sert de base à la fusion à trois voies.
 */
export const snapshots = {
  async save(ws: Workspace): Promise<string> {
    const hash = await workspaceHash(ws);
    await db.put('snapshots', hash, { hash, projectId: ws.project.id, at: Date.now(), workspace: ws } satisfies SnapshotRecord);
    const link = await db.get<{ baseHash?: string }>('links', ws.project.id);
    const old = (await this.records(ws.project.id)).slice(MAX_SNAPSHOTS);
    // La base du dépôt GitLab reste, quel que soit son âge.
    for (const s of old) if (s.hash !== link?.baseHash) await db.delete('snapshots', s.hash);
    return hash;
  },
  async records(projectId: Id): Promise<SnapshotRecord[]> {
    return (await db.all<SnapshotRecord>('snapshots')).filter((s) => s.projectId === projectId).sort((a, b) => b.at - a.at);
  },
  /** Empreintes, de la plus récente à la plus ancienne. */
  async hashes(projectId: Id): Promise<string[]> { return (await this.records(projectId)).map((s) => s.hash); },
  async get(hash: string): Promise<Workspace | null> { return (await db.get<SnapshotRecord>('snapshots', hash))?.workspace ?? null; },
};
