import { setCover, sortedTracks } from '../model/commands';
import { workspaceHash } from '../model/hash';
import type { Id, Person, Project, Workspace } from '../model/schema';
import { secondsToTicks } from '../model/time';
import { parseAnnotations, parseProject } from '../model/validate';
import { db } from './db';

/** Une piste en miniature : sa couleur et ses clips, de 0 à 1 sur la durée du morceau. */
export interface Strip { color: number; clips: [start: number, length: number][] }
export interface ProjectEntry { id: Id; name: string; updatedAt: number; cover: string | null; strips: Strip[]; people: Person[] }
interface ProjectRecord { id: Id; name: string; updatedAt: number; workspace: Workspace }
interface SnapshotRecord { hash: string; projectId: Id; at: number; workspace: Workspace }

const MAX_SNAPSHOTS = 24;

/** Aperçu de l'arrangement, montré quand le projet n'a pas d'image. */
export function stripsOf(p: Project): Strip[] {
  const rows = sortedTracks(p).filter((t) => t.clips.length).slice(0, 8)
    .map((t) => ({ color: t.color, clips: t.clips.slice(0, 80).map((c): [number, number] => [c.start, c.kind === 'midi' ? c.duration : secondsToTicks(c.durationSec, p.tempo.bpm)]) }));
  const end = Math.max(1, ...rows.flatMap((r) => r.clips.map(([start, length]) => start + length)));
  return rows.map((r) => ({ ...r, clips: r.clips.map(([start, length]): [number, number] => [start / end, length / end]) }));
}

const check = (ws: Workspace): Workspace => ({ project: parseProject(ws.project), annotations: parseAnnotations(ws.annotations) });

export const projects = {
  /** `touched` : faux quand le projet a seulement été ouvert. Sa date de modification ne bouge alors pas. */
  async save(ws: Workspace, touched = true): Promise<void> {
    const { id, name } = ws.project;
    const before = touched ? undefined : await db.get<ProjectRecord>('projects', id);
    await db.put('projects', id, { id, name, updatedAt: before?.updatedAt ?? Date.now(), workspace: ws } satisfies ProjectRecord);
  },
  async load(id: Id): Promise<Workspace | null> {
    const r = await db.get<ProjectRecord>('projects', id);
    return r ? check(r.workspace) : null;
  },
  async list(): Promise<ProjectEntry[]> {
    const all = await db.all<ProjectRecord>('projects');
    return all.map(({ id, name, updatedAt, workspace: { project } }) => ({ id, name, updatedAt, cover: project.cover ?? null, strips: stripsOf(project), people: project.people ?? [] })).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async setCover(id: Id, cover: string | null): Promise<void> {
    const ws = await this.load(id);
    if (!ws) throw new Error('Projet introuvable sur cet appareil.');
    await this.save({ ...ws, project: setCover(ws.project, cover) });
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
