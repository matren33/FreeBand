import { canonicalStringify } from '../model/canonical';
import { mergeWorkspaces, pruneAssets, type Conflict } from '../model/merge';
import { POINTER_SCHEMA_ID, type Annotation, type AssetPointer, type Sha256, type Workspace } from '../model/schema';
import { parseAnnotation, parseJson, parsePointer, parseProject } from '../model/validate';
import type { AssetStore } from '../storage/assets';
import { annotationPath, assertNoSecret, assetPath, GIT_ATTRIBUTES, gitBlobId, pointerPath, PROJECT_FILE, workspaceFiles } from './files';
import type { CommitAction, MergeRequest, PackageRef, RemoteProject, RepositoryProvider, TreeEntry } from './provider';

/** Lien entre un projet local et une branche distante. Reste local, n'est jamais versionné. */
export interface RemoteLink {
  host: string;
  projectId: number;
  path: string;
  webUrl: string;
  branch: string;
  /** Commit distant de la dernière synchronisation. Vide : relire la branche au prochain passage. */
  baseCommit: string;
  /** Instantané correspondant, base de la prochaine fusion. */
  baseHash: string;
  /** Dépôt d'origine après un fork : cible des Merge Requests. */
  upstream?: { projectId: number; path: string; branch: string };
}

export interface SnapshotRepo {
  save(ws: Workspace): Promise<string>;
  get(hash: string): Promise<Workspace | null>;
}

export interface SyncOptions {
  /** Au-delà, le média part dans le registre de paquets, hors de l'historique Git. */
  inlineLimit: number;
  onProgress?: (message: string) => void;
}

export interface PullResult { status: 'empty' | 'up-to-date' | 'updated'; workspace: Workspace; conflicts: Conflict[]; link: RemoteLink }
export interface PushResult { status: 'nothing' | 'pushed'; link: RemoteLink; packaged: number }

export class RemoteAheadError extends Error {
  constructor() { super('La branche distante a avancé. Récupérez les changements avant d\'envoyer.'); this.name = 'RemoteAheadError'; }
}

const ASSET_PACKAGE = 'freeband-assets';
const STEMS_PACKAGE = 'freeband-stems';
/** GitLab.com limite la cadence des requêtes de commit au-delà de 20 Mo. */
const BATCH_BYTES = 14 * 1024 * 1024;
const LFS_HEADER = 'version https://git-lfs.github.com/spec/';

export class SyncService {
  constructor(
    readonly provider: RepositoryProvider,
    private readonly assets: AssetStore,
    private readonly snapshots: SnapshotRepo,
    private readonly options: SyncOptions,
  ) {}

  /* ---------------------------------------------------------------- lecture */

  /** Lit un état distant. Les fichiers identiques à `known` ne sont pas téléchargés. */
  async read(projectId: number, ref: string, known: Workspace | null = null): Promise<{ workspace: Workspace; tree: TreeEntry[] } | null> {
    const tree = await this.provider.listTree(projectId, ref);
    const main = tree.find((e) => e.path === PROJECT_FILE);
    if (!main) return null;
    const local = new Map<string, string>();
    if (known) for (const [, text] of workspaceFiles(known)) local.set(await gitBlobId(text), text);
    const text = async (e: TreeEntry) => local.get(e.blobId) ?? new TextDecoder().decode(await this.provider.readBlob(projectId, e.blobId));

    const project = parseProject(parseJson(await text(main)));
    const annotations: Record<string, Annotation> = {};
    await eachLimited(tree.filter((e) => /^annotations\/[^/]+\.json$/.test(e.path)), 6, async (e) => {
      const a = parseAnnotation(parseJson(await text(e)));
      annotations[a.id] = a;
    });
    return { workspace: { project, annotations }, tree };
  }

  /** Ouvre un dépôt existant comme projet local. */
  async clone(remote: RemoteProject, branch: string): Promise<{ workspace: Workspace; link: RemoteLink }> {
    const head = await this.provider.getBranch(remote.id, branch);
    const state = head && await this.read(remote.id, head.commit);
    if (!head || !state) throw new Error('Ce dépôt ne contient pas de projet FreeBand sur cette branche.');
    const baseHash = await this.snapshots.save(state.workspace);
    return { workspace: state.workspace, link: this.link(remote, branch, head.commit, baseHash) };
  }

  link(remote: RemoteProject, branch: string, baseCommit = '', baseHash = ''): RemoteLink {
    return { host: this.provider.host, projectId: remote.id, path: remote.path, webUrl: remote.webUrl, branch, baseCommit, baseHash };
  }

  /** Récupère la branche distante et la fusionne avec l'état local. N'écrit rien sur GitLab. */
  async pull(link: RemoteLink, local: Workspace): Promise<PullResult> {
    const head = await this.provider.getBranch(link.projectId, link.branch);
    if (!head) return { status: 'empty', workspace: local, conflicts: [], link };
    if (head.commit === link.baseCommit) return { status: 'up-to-date', workspace: local, conflicts: [], link };
    const remote = await this.read(link.projectId, head.commit, local);
    if (!remote) return { status: 'empty', workspace: local, conflicts: [], link };
    if (remote.workspace.project.id !== local.project.id) throw new Error('Ce dépôt contient un autre projet FreeBand. Ouvrez-le au lieu de le lier à celui-ci.');
    const base = link.baseHash ? await this.snapshots.get(link.baseHash) : null;
    const merged = mergeWorkspaces(base, local, remote.workspace);
    const baseHash = await this.snapshots.save(remote.workspace);
    return { status: 'updated', ...merged, link: { ...link, baseCommit: head.commit, baseHash } };
  }

  /** Télécharge les médias absents de cet appareil. Chaque empreinte est vérifiée avant l'enregistrement. */
  async fetchAssets(projectId: number, ref: string, ws: Workspace): Promise<{ failed: { sha: Sha256; reason: string }[] }> {
    const wanted: Sha256[] = [];
    for (const sha of Object.keys(ws.project.assets)) if (!(await this.assets.has(sha))) wanted.push(sha);
    const failed: { sha: Sha256; reason: string }[] = [];
    if (!wanted.length) return { failed };
    const tree = new Map((await this.provider.listTree(projectId, ref)).map((e) => [e.path, e.blobId]));
    let done = 0;
    await eachLimited(wanted, 3, async (sha) => {
      const meta = ws.project.assets[sha]!;
      try {
        const inline = tree.get(assetPath(sha, meta)), pointer = tree.get(pointerPath(sha, meta));
        let bytes: Uint8Array;
        if (inline) {
          bytes = await this.provider.readBlob(projectId, inline);
          // Média envoyé avec Git LFS depuis un ordinateur : le blob n'est qu'un pointeur texte.
          if (bytes.length < 1024 && new TextDecoder().decode(bytes).startsWith(LFS_HEADER)) bytes = await this.provider.readLfsFile(projectId, assetPath(sha, meta), ref);
        } else if (pointer) {
          const p = parsePointer(parseJson(new TextDecoder().decode(await this.provider.readBlob(projectId, pointer))));
          if (p.sha256 !== sha) throw new Error('pointeur incohérent');
          bytes = await this.provider.downloadPackageFile(p);
        } else throw new Error('absent du dépôt');
        await this.assets.putVerified(sha, bytes);
      } catch (e) {
        failed.push({ sha, reason: e instanceof Error ? e.message : String(e) });
      }
      this.options.onProgress?.(`Médias : ${++done} sur ${wanted.length}`);
    });
    return { failed };
  }

  /* --------------------------------------------------------------- écriture */

  /** Envoie l'état local. Refuse si la branche a avancé : il faut d'abord fusionner. */
  async push(link: RemoteLink, input: Workspace, message: string): Promise<PushResult> {
    const ws = { ...input, project: pruneAssets(input.project) };
    const head = await this.provider.getBranch(link.projectId, link.branch);
    if (head && head.commit !== link.baseCommit) {
      const empty = !(await this.provider.listTree(link.projectId, head.commit)).some((e) => e.path === PROJECT_FILE);
      if (!empty) throw new RemoteAheadError();
    }
    const written = await this.write({
      projectId: link.projectId, branch: link.branch, ws, message,
      parent: head?.commit ?? null,
      base: link.baseHash ? await this.snapshots.get(link.baseHash) : null,
    });
    const baseHash = await this.snapshots.save(ws);
    return {
      status: written.commit ? 'pushed' : 'nothing', packaged: written.packaged,
      link: { ...link, baseHash, baseCommit: written.raced ? '' : written.commit ?? head?.commit ?? '' },
    };
  }

  private async write(o: {
    projectId: number; branch: string; ws: Workspace; message: string;
    /** Commit dont l'écriture doit partir. */
    parent: string | null;
    base: Workspace | null;
    resetTo?: { sha: string; projectId: number };
  }): Promise<{ commit: string | null; raced: boolean; packaged: number }> {
    const { projectId, branch, ws } = o;
    const files = workspaceFiles(ws);
    for (const text of files.values()) assertNoSecret(text);
    const readFrom = o.resetTo ?? (o.parent ? { sha: o.parent, projectId } : null);
    const tree = new Map((readFrom ? await this.provider.listTree(readFrom.projectId, readFrom.sha) : []).map((e) => [e.path, e.blobId]));

    // 1. Médias, avant le document qui les cite : la branche reste lisible à chaque commit.
    const missing: string[] = [];
    const uploads: { action: CommitAction; size: number }[] = [];
    let packaged = 0;
    for (const [sha, meta] of Object.entries(ws.project.assets)) {
      if (tree.has(assetPath(sha, meta)) || tree.has(pointerPath(sha, meta))) continue;
      const bytes = await this.assets.get(sha);
      if (!bytes) { missing.push(meta.name); continue; }
      if (bytes.length <= this.options.inlineLimit) {
        uploads.push({ size: bytes.length * 4 / 3, action: { action: 'create', path: assetPath(sha, meta), content: { bytes } } });
        continue;
      }
      const ref: PackageRef = { projectId, packageName: ASSET_PACKAGE, packageVersion: sha.slice(0, 16), fileName: `${sha}.${meta.ext}` };
      this.options.onProgress?.(`Envoi de ${meta.name} dans le registre de paquets`);
      await this.provider.uploadPackageFile(ref, bytes);
      const pointer: AssetPointer = { schema: POINTER_SCHEMA_ID, version: 1, sha256: sha, size: bytes.length, storage: 'gitlab-package', ...ref };
      uploads.push({ size: 600, action: { action: 'create', path: pointerPath(sha, meta), content: { text: canonicalStringify(pointer) } } });
      packaged++;
    }
    if (missing.length) throw new Error(`Médias absents de cet appareil : ${missing.slice(0, 3).join(', ')}. Récupérez-les avant d'envoyer.`);

    const batches: CommitAction[][] = [];
    let size = Infinity;
    for (const u of uploads) {
      if (size + u.size > BATCH_BYTES) { batches.push([]); size = 0; }
      batches.at(-1)!.push(u.action);
      size += u.size;
    }

    // 2. Document et commentaires.
    const documents: CommitAction[] = [];
    if (!tree.has('.gitattributes')) documents.push({ action: 'create', path: '.gitattributes', content: { text: GIT_ATTRIBUTES } });
    for (const [path, text] of files) {
      const existing = tree.get(path);
      if (existing === undefined) documents.push({ action: 'create', path, content: { text } });
      else if (existing !== await gitBlobId(text)) {
        // Verrou optimiste : GitLab refuse si quelqu'un a modifié project.json entre-temps.
        const lock = path === PROJECT_FILE && !o.resetTo && o.parent ? (await this.provider.readFile(projectId, path, o.parent))?.lastCommitId : undefined;
        documents.push({ action: 'update', path, content: { text }, ...(lock ? { lastCommitId: lock } : {}) });
      }
    }
    // Seules les suppressions voulues localement : un fichier inconnu de la base vient de quelqu'un d'autre.
    for (const id of Object.keys(o.base?.annotations ?? {})) {
      if (!ws.annotations[id] && tree.has(annotationPath(id))) documents.push({ action: 'delete', path: annotationPath(id) });
    }

    const commits = batches.map((actions, i) => ({ actions, message: `Médias ${i + 1}/${batches.length}\n\n${o.message}` }));
    if (documents.length) commits.push({ actions: documents, message: o.message });
    let commit: string | null = null;
    for (const [i, c] of commits.entries()) {
      this.options.onProgress?.(`Commit ${i + 1} sur ${commits.length}`);
      commit = await this.provider.commit(projectId, { branch, ...c, ...(i === 0 && o.resetTo ? { resetTo: o.resetTo } : {}) });
    }
    // Une personne a pu écrire pendant l'envoi : la branche est relue au prochain passage.
    const raced = commit !== null && commits.length > 0 && (await this.provider.getBranch(projectId, branch))?.commit !== commit;
    return { commit, raced, packaged };
  }

  /* ----------------------------------------------------------- collaboration */

  /** Crée une branche, y envoie l'état local et ouvre une Merge Request. */
  async propose(link: RemoteLink, ws: Workspace, o: { branch: string; title: string; description: string; target: { projectId: number; branch: string } }): Promise<{ mr: MergeRequest; link: RemoteLink }> {
    let source = link;
    if (o.branch !== link.branch) {
      const from = link.baseCommit || (await this.provider.getBranch(link.projectId, link.branch))?.commit;
      if (!from) throw new Error('Envoyez d\'abord une première version du projet.');
      const created = await this.provider.createBranch(link.projectId, o.branch, from);
      source = { ...link, branch: created.name, baseCommit: created.commit };
    } else if (o.target.projectId === link.projectId && o.target.branch === link.branch) {
      throw new Error('La branche proposée et la branche cible sont identiques. Donnez un autre nom.');
    }
    const pushed = await this.push(source, ws, o.title);
    const mr = await this.provider.openMergeRequest(link.projectId, {
      sourceBranch: source.branch, targetProjectId: o.target.projectId, targetBranch: o.target.branch, title: o.title, description: o.description,
    });
    return { mr, link: pushed.link };
  }

  /**
   * Prépare la résolution d'une MR en conflit. Rien n'est écrit avant `apply()`.
   *
   * L'API Commits ne crée pas de commit de fusion à deux parents. La branche source est donc réécrite :
   * tête de la branche cible + un commit au contenu fusionné. La MR devient fusionnable sans conflit.
   * L'ancienne tête reste dans une branche `backup/…`.
   */
  async prepareMergeRequest(targetProjectId: number, iid: number): Promise<{
    mr: MergeRequest; workspace: Workspace; conflicts: Conflict[]; backupBranch: string; apply(): Promise<void>;
  }> {
    const mr = await this.provider.getMergeRequest(targetProjectId, iid);
    if (!mr.headSha) throw new Error('GitLab prépare encore cette Merge Request. Réessayez dans quelques secondes.');
    const headSha = mr.headSha;
    const target = await this.provider.getBranch(targetProjectId, mr.targetBranch);
    if (!target) throw new Error('La branche cible n\'existe plus.');
    // GitLab garde la tête d'une MR dans le projet cible, même si elle vient d'un fork.
    const [ours, theirs, base] = await Promise.all([
      this.read(targetProjectId, target.commit), this.read(targetProjectId, headSha), mr.baseSha ? this.read(targetProjectId, mr.baseSha) : null,
    ]);
    if (!ours || !theirs) throw new Error('Une des deux branches ne contient pas de projet FreeBand.');
    const merged = mergeWorkspaces(base?.workspace ?? null, ours.workspace, theirs.workspace);
    const backupBranch = `backup/${mr.sourceBranch.replace(/[^A-Za-z0-9._-]+/g, '-')}-${headSha.slice(0, 8)}`;
    return {
      mr, ...merged, backupBranch,
      apply: async () => {
        const got = await this.fetchAssets(targetProjectId, headSha, merged.workspace);
        const fromTarget = got.failed.length ? await this.fetchAssets(targetProjectId, target.commit, merged.workspace) : got;
        if (fromTarget.failed.length) throw new Error(`${fromTarget.failed.length} média(s) impossible(s) à récupérer : ${fromTarget.failed[0]!.reason}`);
        const now = await this.provider.getBranch(mr.sourceProjectId, mr.sourceBranch);
        if (now?.commit !== headSha) throw new RemoteAheadError();
        if (!(await this.provider.getBranch(mr.sourceProjectId, backupBranch))) await this.provider.createBranch(mr.sourceProjectId, backupBranch, headSha);
        await this.write({
          projectId: mr.sourceProjectId, branch: mr.sourceBranch, ws: merged.workspace, message: `Fusion de ${mr.targetBranch} : ${mr.title}`,
          parent: target.commit, base: ours.workspace, resetTo: { sha: target.commit, projectId: targetProjectId },
        });
      },
    };
  }

  /** Étiquette une version. Avec des fichiers : crée une Release et range les fichiers dans le registre de paquets. */
  async release(link: RemoteLink, o: { tag: string; description: string; files: { name: string; bytes: Uint8Array }[] }): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(o.tag)) throw new Error('Nom de version : lettres, chiffres, points et tirets seulement.');
    if (!link.baseCommit) throw new Error('Synchronisez le projet avant de créer une version.');
    if (!o.files.length) { await this.provider.createTag(link.projectId, o.tag, link.baseCommit, o.description); return; }
    const refs: PackageRef[] = [];
    for (const f of o.files) {
      const ref: PackageRef = { projectId: link.projectId, packageName: STEMS_PACKAGE, packageVersion: o.tag, fileName: f.name };
      this.options.onProgress?.(`Envoi de ${f.name}`);
      await this.provider.uploadPackageFile(ref, f.bytes);
      refs.push(ref);
    }
    await this.provider.createRelease(link.projectId, { tag: o.tag, ref: link.baseCommit, name: o.tag, description: o.description, files: refs });
  }
}

async function eachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await run(items[next++]!);
  }));
}

/** Nom de fichier sûr pour une URL de paquet et pour le disque. */
export function safeFileName(name: string): string {
  const s = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+|[-.]+$/g, '');
  return s.slice(0, 80) || 'piste';
}
