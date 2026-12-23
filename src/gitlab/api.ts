import {
  RemoteError, type CommitRequest, type MergeRequest, type PackageRef, type RemoteBranch, type RemoteFile, type RemoteProject,
  type RemoteUser, type RepositoryProvider, type TreeEntry,
} from './provider';

/** Origine HTTPS seule : le jeton ne part jamais en clair ni vers un chemin inattendu. */
export function normalizeHost(input: string): string {
  const text = input.trim();
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new Error('Adresse GitLab invalide'); }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('L\'adresse GitLab doit commencer par https://');
  if (url.username || url.password) throw new Error('L\'adresse GitLab ne doit pas contenir d\'identifiants');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64Text = (b64: string): string => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  json?: unknown;
  body?: Uint8Array;
  retry?: boolean;
}

type Raw = Record<string, any>;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

export class GitLabApi implements RepositoryProvider {
  readonly host: string;

  constructor(host: string, /** `null` : lecture anonyme d'un projet public. */
    private readonly token: () => Promise<string | null>, private readonly http: typeof fetch = (...a) => fetch(...a)) {
    this.host = normalizeHost(host);
  }

  private async send(method: string, path: string, o: RequestOptions = {}): Promise<Response> {
    const url = new URL(`${this.host}/api/v4${path}`);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const safe = method === 'GET' || o.retry === true;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      const token = await this.token();
      try {
        res = await this.http(url.href, {
          method,
          // `Authorization` (et non `PRIVATE-TOKEN`) : le navigateur le retire lors d'une redirection vers un autre domaine.
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(o.json !== undefined ? { 'Content-Type': 'application/json' } : o.body ? { 'Content-Type': 'application/octet-stream' } : {}),
          },
          ...(o.json !== undefined ? { body: JSON.stringify(o.json) } : o.body ? { body: o.body as BodyInit } : {}),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
        });
      } catch (e) {
        if (safe && attempt < 2) { await sleep(500 * 2 ** attempt); continue; }
        throw new RemoteError(0, `GitLab injoignable : ${e instanceof Error ? e.message : String(e)}`);
      }
      if (res.ok) return res;
      // 429 : la requête n'a pas été exécutée, la reprise est sûre même pour une écriture.
      if (res.status === 429 && attempt < 4) {
        const wait = Number(res.headers.get('Retry-After')) || 2 ** attempt * 2;
        await sleep(Math.min(wait, 60) * 1000);
        continue;
      }
      if (safe && res.status >= 500 && attempt < 2) { await sleep(500 * 2 ** attempt); continue; }
      throw new RemoteError(res.status, await explain(res));
    }
  }
  private async json<T = Raw>(method: string, path: string, o?: RequestOptions): Promise<T> {
    return (await this.send(method, path, o)).json() as Promise<T>;
  }
  private async bytes(path: string, o?: RequestOptions): Promise<Uint8Array> {
    return new Uint8Array(await (await this.send('GET', path, o)).arrayBuffer());
  }
  private async orNull<T>(p: Promise<T>): Promise<T | null> {
    try { return await p; } catch (e) { if (e instanceof RemoteError && e.status === 404) return null; throw e; }
  }

  async currentUser(): Promise<RemoteUser> {
    const u = await this.json('GET', '/user');
    return { id: u.id, username: String(u.username), name: String(u.name) };
  }
  async getProject(idOrPath: number | string): Promise<RemoteProject> { return project(await this.json('GET', `/projects/${enc(String(idOrPath))}`)); }
  async listProjects(search: string): Promise<RemoteProject[]> {
    const list = await this.json<Raw[]>('GET', '/projects', { query: { membership: true, min_access_level: 30, order_by: 'last_activity_at', per_page: 30, search: search || undefined } });
    return list.map(project);
  }
  async createProject(name: string, visibility: 'private' | 'public'): Promise<RemoteProject> {
    return project(await this.json('POST', '/projects', { json: { name, visibility, default_branch: 'main', initialize_with_readme: false } }));
  }
  async forkProject(id: number): Promise<RemoteProject> {
    const fork = await this.json('POST', `/projects/${id}/fork`, { json: {} });
    for (let i = 0; i < 60; i++) {
      const p = await this.json('GET', `/projects/${fork.id}`);
      if (p.import_status === 'failed') throw new RemoteError(500, 'GitLab n\'a pas pu créer le fork.');
      if (p.import_status === 'finished' || p.import_status === 'none') return project(p);
      await sleep(1500);
    }
    throw new RemoteError(504, 'Le fork est encore en cours. Réessayez dans une minute.');
  }

  async listBranches(projectId: number): Promise<RemoteBranch[]> {
    return (await this.json<Raw[]>('GET', `/projects/${projectId}/repository/branches`, { query: { per_page: 100 } })).map(branch);
  }
  async getBranch(projectId: number, name: string): Promise<RemoteBranch | null> {
    const b = await this.orNull(this.json('GET', `/projects/${projectId}/repository/branches/${enc(name)}`));
    return b && branch(b);
  }
  async createBranch(projectId: number, name: string, from: string): Promise<RemoteBranch> {
    return branch(await this.json('POST', `/projects/${projectId}/repository/branches`, { query: { branch: name, ref: from } }));
  }

  async listTree(projectId: number, ref: string): Promise<TreeEntry[]> {
    const out: TreeEntry[] = [];
    for (let page: string | null = '1'; page;) {
      const res: Response | null = await this.orNull(this.send('GET', `/projects/${projectId}/repository/tree`, { query: { ref, recursive: true, per_page: 100, page } }));
      if (!res) return out;
      for (const e of (await res.json()) as Raw[]) if (e.type === 'blob') out.push({ path: String(e.path), blobId: String(e.id) });
      page = res.headers.get('X-Next-Page') || null;
    }
    return out;
  }
  async readFile(projectId: number, path: string, ref: string): Promise<RemoteFile | null> {
    const f = await this.orNull(this.json('GET', `/projects/${projectId}/repository/files/${enc(path)}`, { query: { ref } }));
    return f && { text: fromBase64Text(f.content), lastCommitId: String(f.last_commit_id) };
  }
  readBlob(projectId: number, blobId: string): Promise<Uint8Array> { return this.bytes(`/projects/${projectId}/repository/blobs/${enc(blobId)}/raw`); }
  readLfsFile(projectId: number, path: string, ref: string): Promise<Uint8Array> {
    return this.bytes(`/projects/${projectId}/repository/files/${enc(path)}/raw`, { query: { ref, lfs: true } });
  }

  async commit(projectId: number, r: CommitRequest): Promise<string> {
    const c = await this.json('POST', `/projects/${projectId}/repository/commits`, {
      json: {
        branch: r.branch,
        commit_message: r.message,
        ...(r.resetTo ? { start_sha: r.resetTo.sha, force: true, ...(r.resetTo.projectId !== projectId ? { start_project: r.resetTo.projectId } : {}) } : {}),
        actions: r.actions.map((a) => (a.action === 'delete'
          ? { action: 'delete', file_path: a.path }
          : {
            action: a.action, file_path: a.path,
            ...('text' in a.content ? { content: a.content.text } : { content: toBase64(a.content.bytes), encoding: 'base64' }),
            ...(a.lastCommitId ? { last_commit_id: a.lastCommitId } : {}),
          })),
      },
    });
    return String(c.id);
  }

  async listMergeRequests(projectId: number): Promise<MergeRequest[]> {
    return (await this.json<Raw[]>('GET', `/projects/${projectId}/merge_requests`, { query: { state: 'opened', per_page: 50 } })).map(mergeRequest);
  }
  async getMergeRequest(projectId: number, iid: number): Promise<MergeRequest> {
    return mergeRequest(await this.json('GET', `/projects/${projectId}/merge_requests/${iid}`));
  }
  async openMergeRequest(sourceProjectId: number, o: { sourceBranch: string; targetProjectId: number; targetBranch: string; title: string; description: string }): Promise<MergeRequest> {
    return mergeRequest(await this.json('POST', `/projects/${sourceProjectId}/merge_requests`, {
      json: {
        source_branch: o.sourceBranch, target_branch: o.targetBranch, target_project_id: o.targetProjectId,
        title: o.title, description: o.description, allow_collaboration: true,
      },
    }));
  }

  async createTag(projectId: number, name: string, ref: string, message: string): Promise<void> {
    await this.json('POST', `/projects/${projectId}/repository/tags`, { json: { tag_name: name, ref, ...(message ? { message } : {}) } });
  }
  async createRelease(projectId: number, o: { tag: string; ref: string; name: string; description: string; files: PackageRef[] }): Promise<string> {
    const r = await this.json('POST', `/projects/${projectId}/releases`, {
      json: {
        tag_name: o.tag, ref: o.ref, name: o.name, description: o.description,
        assets: { links: o.files.map((f) => ({ name: f.fileName, url: `${this.host}/api/v4${packagePath(f)}`, link_type: 'package' })) },
      },
    });
    return String(r._links?.self ?? '');
  }

  async uploadPackageFile(ref: PackageRef, bytes: Uint8Array): Promise<void> {
    await this.send('PUT', packagePath(ref), { body: bytes, retry: true });
  }
  downloadPackageFile(ref: PackageRef): Promise<Uint8Array> { return this.bytes(packagePath(ref)); }

  /* Notes d'un ticket : boîte aux lettres de la signalisation P2P. */
  async findOrCreateIssue(projectId: number, title: string, description: string): Promise<number> {
    const found = await this.json<Raw[]>('GET', `/projects/${projectId}/issues`, { query: { state: 'opened', search: title, in: 'title', per_page: 20 } });
    const same = found.filter((i) => i.title === title).map((i) => Number(i.iid)).sort((a, b) => a - b)[0];
    return same ?? Number((await this.json('POST', `/projects/${projectId}/issues`, { json: { title, description, confidential: true } })).iid);
  }
  async listNotes(projectId: number, iid: number, page = 1): Promise<{ id: number; body: string }[]> {
    const notes = await this.json<Raw[]>('GET', `/projects/${projectId}/issues/${iid}/notes`, { query: { order_by: 'created_at', sort: 'desc', per_page: 50, page } });
    return notes.filter((n) => !n.system).map((n) => ({ id: Number(n.id), body: String(n.body) }));
  }
  async postNote(projectId: number, iid: number, body: string): Promise<number> {
    return Number((await this.json('POST', `/projects/${projectId}/issues/${iid}/notes`, { json: { body } })).id);
  }
  async deleteNote(projectId: number, iid: number, noteId: number): Promise<void> { await this.send('DELETE', `/projects/${projectId}/issues/${iid}/notes/${noteId}`); }
}

const packagePath = (r: PackageRef): string => `/projects/${r.projectId}/packages/generic/${enc(r.packageName)}/${enc(r.packageVersion)}/${enc(r.fileName)}`;

const project = (p: Raw): RemoteProject => ({
  id: Number(p.id), path: String(p.path_with_namespace), name: String(p.name), webUrl: String(p.web_url),
  defaultBranch: p.default_branch ? String(p.default_branch) : null, forkedFrom: p.forked_from_project ? Number(p.forked_from_project.id) : null,
});
const branch = (b: Raw): RemoteBranch => ({ name: String(b.name), commit: String(b.commit.id), protected: b.protected === true });
const mergeRequest = (m: Raw): MergeRequest => ({
  iid: Number(m.iid), title: String(m.title), webUrl: String(m.web_url), state: String(m.state), hasConflicts: m.has_conflicts === true,
  sourceProjectId: Number(m.source_project_id), targetProjectId: Number(m.target_project_id),
  sourceBranch: String(m.source_branch), targetBranch: String(m.target_branch), author: String(m.author?.name ?? ''),
  baseSha: m.diff_refs?.base_sha ?? null, headSha: m.sha ?? null,
});

async function explain(res: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await res.json()) as Raw;
    const m = body.message ?? body.error_description ?? body.error;
    detail = typeof m === 'string' ? m : m ? JSON.stringify(m) : '';
  } catch { /* corps vide ou HTML */ }
  const known: Record<number, string> = {
    401: 'Session GitLab expirée ou jeton refusé. Reconnectez-vous.',
    403: 'GitLab refuse cette action : droits ou portée du jeton insuffisants.',
    404: 'Introuvable sur GitLab, ou accès refusé.',
    413: 'Fichier trop volumineux pour cette instance GitLab.',
    429: 'GitLab limite le nombre de requêtes. Attendez une minute.',
  };
  return [known[res.status] ?? `GitLab a répondu ${res.status}.`, detail.slice(0, 300)].filter(Boolean).join(' ');
}
