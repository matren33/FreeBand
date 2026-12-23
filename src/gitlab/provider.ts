/**
 * Contrat entre la synchronisation et l'hébergeur.
 * `SyncService` ne connaît que cette interface : un autre hébergeur Git s'ajoute sans toucher au reste.
 */

export interface RemoteUser { id: number; username: string; name: string }
export interface RemoteProject { id: number; path: string; name: string; webUrl: string; defaultBranch: string | null; forkedFrom: number | null }
export interface RemoteBranch { name: string; commit: string; protected: boolean }
export interface TreeEntry { path: string; blobId: string }
export interface RemoteFile { text: string; lastCommitId: string }

export type FileContent = { text: string } | { bytes: Uint8Array };
export type CommitAction =
  | { action: 'create' | 'update'; path: string; content: FileContent; lastCommitId?: string }
  | { action: 'delete'; path: string };

export interface CommitRequest {
  branch: string;
  message: string;
  actions: CommitAction[];
  /** Repart de ce commit en écrasant la branche. Sert à rendre une MR fusionnable. */
  resetTo?: { sha: string; projectId: number };
}

export interface MergeRequest {
  iid: number;
  title: string;
  webUrl: string;
  state: string;
  hasConflicts: boolean;
  sourceProjectId: number;
  targetProjectId: number;
  sourceBranch: string;
  targetBranch: string;
  author: string;
  baseSha: string | null;
  headSha: string | null;
}

export interface PackageRef { projectId: number; packageName: string; packageVersion: string; fileName: string }

export interface RepositoryProvider {
  readonly host: string;
  currentUser(): Promise<RemoteUser>;
  getProject(idOrPath: number | string): Promise<RemoteProject>;
  listProjects(search: string): Promise<RemoteProject[]>;
  createProject(name: string, visibility: 'private' | 'public'): Promise<RemoteProject>;
  /** Attend la fin de la copie. */
  forkProject(id: number): Promise<RemoteProject>;

  listBranches(projectId: number): Promise<RemoteBranch[]>;
  /** `null` si la branche n'existe pas (dépôt vide compris). */
  getBranch(projectId: number, name: string): Promise<RemoteBranch | null>;
  createBranch(projectId: number, name: string, from: string): Promise<RemoteBranch>;

  listTree(projectId: number, ref: string): Promise<TreeEntry[]>;
  readFile(projectId: number, path: string, ref: string): Promise<RemoteFile | null>;
  readBlob(projectId: number, blobId: string): Promise<Uint8Array>;
  /** Octets d'un fichier, en suivant un pointeur Git LFS. */
  readLfsFile(projectId: number, path: string, ref: string): Promise<Uint8Array>;
  commit(projectId: number, request: CommitRequest): Promise<string>;

  listMergeRequests(projectId: number): Promise<MergeRequest[]>;
  getMergeRequest(projectId: number, iid: number): Promise<MergeRequest>;
  openMergeRequest(sourceProjectId: number, options: { sourceBranch: string; targetProjectId: number; targetBranch: string; title: string; description: string }): Promise<MergeRequest>;

  createTag(projectId: number, name: string, ref: string, message: string): Promise<void>;
  createRelease(projectId: number, options: { tag: string; ref: string; name: string; description: string; files: PackageRef[] }): Promise<string>;

  uploadPackageFile(ref: PackageRef, bytes: Uint8Array): Promise<void>;
  downloadPackageFile(ref: PackageRef): Promise<Uint8Array>;
}

export class RemoteError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'RemoteError'; }
}
