import { beforeEach, describe, expect, it } from 'vitest';
import { canonicalStringify } from '../../src/model/canonical';
import { updateTrack } from '../../src/model/commands';
import { sha256Hex, workspaceHash } from '../../src/model/hash';
import type { Workspace } from '../../src/model/schema';
import { GitLabApi, normalizeHost } from '../../src/gitlab/api';
import { pkceChallenge } from '../../src/gitlab/auth';
import { assertNoSecret, gitBlobId } from '../../src/gitlab/files';
import type { CommitRequest, MergeRequest, PackageRef, RemoteBranch, RemoteProject, RepositoryProvider, TreeEntry } from '../../src/gitlab/provider';
import { RemoteAheadError, safeFileName, SyncService } from '../../src/gitlab/sync';
import { MemoryStore } from '../../src/storage/assets';
import { asset, audioClip, clone, sample, track } from './helpers';

type Files = Map<string, Uint8Array>;
const bytesOf = (c: { text: string } | { bytes: Uint8Array }) => ('text' in c ? new TextEncoder().encode(c.text) : c.bytes);

/** GitLab en mémoire : commits, branches, paquets et verrou `last_commit_id`. */
class FakeRemote implements RepositoryProvider {
  host = 'https://gitlab.example';
  commits = new Map<string, { files: Files; parent: string | null }>();
  branches = new Map<string, string>();
  packages = new Map<string, Uint8Array>();
  mrs: MergeRequest[] = [];
  tags: string[] = [];
  blobReads = 0;
  private n = 0;
  readonly project: RemoteProject = { id: 1, path: 'groupe/titre', name: 'titre', webUrl: 'https://gitlab.example/groupe/titre', defaultBranch: 'main', forkedFrom: null };

  async currentUser() { return { id: 1, username: 'u', name: 'U' }; }
  async getProject() { return this.project; }
  async listProjects() { return [this.project]; }
  async createProject() { return this.project; }
  async forkProject() { return this.project; }
  async listBranches(): Promise<RemoteBranch[]> { return [...this.branches].map(([name, commit]) => ({ name, commit, protected: false })); }
  async getBranch(_: number, name: string): Promise<RemoteBranch | null> { const c = this.branches.get(name); return c ? { name, commit: c, protected: false } : null; }
  async createBranch(_: number, name: string, from: string) { this.branches.set(name, this.resolve(from)); return { name, commit: this.resolve(from), protected: false }; }
  resolve(ref: string): string { return this.branches.get(ref) ?? ref; }
  files(ref: string): Files { return this.commits.get(this.resolve(ref))?.files ?? new Map(); }
  async listTree(_: number, ref: string): Promise<TreeEntry[]> { return Promise.all([...this.files(ref)].map(async ([path, b]) => ({ path, blobId: await gitBlobId(b) }))); }
  async readFile(_: number, path: string, ref: string) {
    const b = this.files(ref).get(path);
    if (!b) return null;
    return { text: new TextDecoder().decode(b), lastCommitId: this.lastFor(path, this.resolve(ref)) };
  }
  lastFor(path: string, commit: string): string {
    const c = this.commits.get(commit)!;
    return c.parent && this.commits.get(c.parent)!.files.get(path) === c.files.get(path) ? this.lastFor(path, c.parent) : commit;
  }
  async readBlob(_: number, id: string) {
    this.blobReads++;
    for (const c of this.commits.values()) for (const b of c.files.values()) if ((await gitBlobId(b)) === id) return b;
    throw new Error('blob');
  }
  async readLfsFile(): Promise<Uint8Array> { throw new Error('lfs'); }
  async commit(_: number, r: CommitRequest) {
    const parent = r.resetTo?.sha ?? this.branches.get(r.branch) ?? null;
    const files: Files = new Map(parent ? this.commits.get(parent)!.files : []);
    for (const a of r.actions) {
      if (a.action === 'delete') { files.delete(a.path); continue; }
      if (a.action === 'create' && files.has(a.path)) throw new Error('existe déjà');
      if (a.action === 'update' && a.lastCommitId && a.lastCommitId !== this.lastFor(a.path, parent!)) throw new Error('fichier modifié entre-temps');
      files.set(a.path, bytesOf(a.content));
    }
    const id = `c${++this.n}`;
    this.commits.set(id, { files, parent });
    this.branches.set(r.branch, id);
    return id;
  }
  async listMergeRequests() { return this.mrs; }
  async getMergeRequest(_: number, iid: number) { return this.mrs.find((m) => m.iid === iid)!; }
  async openMergeRequest(sourceProjectId: number, o: { sourceBranch: string; targetProjectId: number; targetBranch: string; title: string }) {
    const mr: MergeRequest = { iid: this.mrs.length + 1, title: o.title, webUrl: '', state: 'opened', hasConflicts: false, sourceProjectId, targetProjectId: o.targetProjectId, sourceBranch: o.sourceBranch, targetBranch: o.targetBranch, author: '', baseSha: this.branches.get(o.targetBranch)!, headSha: this.branches.get(o.sourceBranch)! };
    this.mrs.push(mr);
    return mr;
  }
  async createTag(_: number, name: string) { this.tags.push(name); }
  async createRelease() { return ''; }
  async uploadPackageFile(r: PackageRef, b: Uint8Array) { this.packages.set(JSON.stringify([r.projectId, r.packageName, r.packageVersion, r.fileName]), b); }
  async downloadPackageFile(r: PackageRef) { return this.packages.get(JSON.stringify([r.projectId, r.packageName, r.packageVersion, r.fileName]))!; }
}

function machine(remote: FakeRemote) {
  const assets = new MemoryStore();
  const saved = new Map<string, Workspace>();
  const snapshots = {
    save: async (ws: Workspace) => { const h = await workspaceHash(ws); saved.set(h, clone(ws)); return h; },
    get: async (h: string) => saved.get(h) ?? null,
  };
  return { assets, sync: new SyncService(remote, assets, snapshots, { inlineLimit: 1000 }) };
}

/** Projet avec un petit média (dans Git) et un gros (dans les paquets). */
async function realWorkspace(store: MemoryStore): Promise<Workspace> {
  const small = await store.put(new Uint8Array(500).fill(1)), big = await store.put(new Uint8Array(5000).fill(2));
  const p = sample();
  p.assets = { [small]: { ...asset('petit.wav'), size: 500 }, [big]: { ...asset('gros.wav'), size: 5000 } };
  p.tracks[0]!.clips = [audioClip('c1', { asset: small }), audioClip('c2', { asset: big, start: 9600 })];
  return { project: p, annotations: {} };
}

describe('synchronisation', () => {
  let remote: FakeRemote;
  beforeEach(() => { remote = new FakeRemote(); });

  it('envoie, range les gros médias hors de Git, puis se clone ailleurs à l\'identique', async () => {
    const a = machine(remote), b = machine(remote);
    const ws = await realWorkspace(a.assets);
    const pushed = await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'Première version');
    expect(pushed).toMatchObject({ status: 'pushed', packaged: 1 });
    const paths = [...remote.files('main').keys()];
    expect(paths.filter((p) => p.endsWith('.wav'))).toHaveLength(1);
    expect(paths.filter((p) => p.endsWith('.ptr.json'))).toHaveLength(1);
    expect(paths).toContain('.gitattributes');

    const cloned = await b.sync.clone(remote.project, 'main');
    expect(canonicalStringify(cloned.workspace.project)).toBe(canonicalStringify(ws.project));
    expect(await b.sync.fetchAssets(1, 'main', cloned.workspace)).toEqual({ failed: [] });
    for (const sha of Object.keys(ws.project.assets)) expect(await sha256Hex((await b.assets.get(sha))!)).toBe(sha);
    expect((await a.sync.push(pushed.link, ws, 'Rien')).status).toBe('nothing');
  });

  it('refuse d\'écraser, puis fusionne deux éditions concurrentes', async () => {
    const a = machine(remote), b = machine(remote);
    const ws = await realWorkspace(a.assets);
    const first = await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1');
    const other = await b.sync.clone(remote.project, 'main');
    await b.sync.push(other.link, { ...other.workspace, project: updateTrack(other.workspace.project, 'piano', { volumeDb: -6 }) }, 'Piano plus bas');

    const mine = { ...ws, project: updateTrack(ws.project, 'voix', { pan: -0.4 }) };
    await expect(a.sync.push(first.link, mine, 'Voix')).rejects.toBeInstanceOf(RemoteAheadError);
    const pulled = await a.sync.pull(first.link, mine);
    expect(pulled).toMatchObject({ status: 'updated', conflicts: [] });
    expect((await a.sync.push(pulled.link, pulled.workspace, 'Voix')).status).toBe('pushed');
    const final = (await b.sync.read(1, 'main'))!.workspace.project;
    expect(final.tracks.find((t) => t.id === 'piano')!.volumeDb).toBe(-6);
    expect(final.tracks.find((t) => t.id === 'voix')!.pan).toBe(-0.4);
  });

  it('ne supprime pas un commentaire que personne ici n\'a vu', async () => {
    const a = machine(remote);
    const ws = await realWorkspace(a.assets);
    const first = await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1');
    const text = canonicalStringify({ schema: 'freeband/annotation', version: 1, id: 'autre', tick: 0, trackId: null, author: 'B', text: 'Bonjour', resolved: false, createdAt: 1, updatedAt: 1, replies: [] });
    const id = await remote.commit(1, { branch: 'main', message: '', actions: [{ action: 'create', path: 'annotations/autre.json', content: { text } }] });
    await a.sync.push({ ...first.link, baseCommit: id }, { ...ws, project: updateTrack(ws.project, 'voix', { mute: true }) }, 'v2');
    expect(remote.files('main').has('annotations/autre.json')).toBe(true);
  });

  it('ne télécharge pas les fichiers déjà identiques', async () => {
    const a = machine(remote);
    const ws = await realWorkspace(a.assets);
    await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1');
    remote.blobReads = 0;
    await a.sync.read(1, 'main', ws);
    expect(remote.blobReads).toBe(0);
  });

  it('ouvre une MR depuis une branche, puis la rend fusionnable avec sauvegarde', async () => {
    const a = machine(remote);
    const ws = await realWorkspace(a.assets);
    const first = await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1');
    const verse = { ...ws, project: updateTrack(ws.project, 'voix', { volumeDb: -2 }) };
    const { mr } = await a.sync.propose(first.link, verse, { branch: 'couplet-2', title: 'Couplet 2', description: '', target: { projectId: 1, branch: 'main' } });
    const old = remote.branches.get('couplet-2')!;
    await a.sync.push(first.link, { ...ws, project: updateTrack(ws.project, 'piano', { pan: 0.3 }) }, 'Piano');

    const plan = await a.sync.prepareMergeRequest(1, mr.iid);
    expect(remote.branches.get('couplet-2')).toBe(old);
    await plan.apply();
    const head = remote.branches.get('couplet-2')!;
    expect(remote.commits.get(head)!.parent).toBe(remote.branches.get('main'));
    expect(remote.branches.get(plan.backupBranch)).toBe(old);
    const merged = (await a.sync.read(1, 'couplet-2'))!.workspace.project;
    expect(merged.tracks.map((t) => [t.id, t.volumeDb, t.pan])).toEqual([['piano', 0, 0.3], ['voix', -2, 0]]);
  });

  it('refuse un média altéré', async () => {
    const a = machine(remote), b = machine(remote);
    const ws = await realWorkspace(a.assets);
    await a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1');
    for (const k of remote.packages.keys()) remote.packages.set(k, new Uint8Array(5000).fill(9));
    const { failed } = await b.sync.fetchAssets(1, 'main', ws);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toMatch(/intégrité/);
  });

  it('bloque un jeton collé dans le projet', async () => {
    const a = machine(remote);
    const ws = await realWorkspace(a.assets);
    ws.project.tracks.push(track('fuite', 'audio', { name: `glpat-${'x'.repeat(20)}` }));
    await expect(a.sync.push(a.sync.link(remote.project, 'main'), ws, 'v1')).rejects.toThrow(/jeton GitLab/);
    expect(() => assertNoSecret('glissando')).not.toThrow();
  });
});

describe('client HTTP', () => {
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

  it('envoie le jeton dans Authorization et encode les chemins', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = new GitLabApi('gitlab.com', async () => 'secret', async (url, init) => { calls.push({ url: String(url), init: init! }); return reply(200, { content: btoa('{}'), last_commit_id: 'z' }); });
    await api.readFile(5, 'annotations/a.json', 'feat/x');
    expect(calls[0]!.url).toBe('https://gitlab.com/api/v4/projects/5/repository/files/annotations%2Fa.json?ref=feat%2Fx');
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: 'Bearer secret' });
    expect(calls[0]!.init.credentials).toBe('omit');
  });
  it('réécrit une branche au-dessus d\'un autre dépôt avec les champs de l\'API Commits', async () => {
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    const api = new GitLabApi('gitlab.com', async () => 't', async (url, init) => { sent = { url: String(url), body: JSON.parse(String(init!.body)) }; return reply(201, { id: 'abc' }); });
    expect(await api.commit(7, { branch: 'couplet', message: 'm', resetTo: { sha: 'f'.repeat(40), projectId: 1 }, actions: [
      { action: 'create', path: 'assets/a.wav', content: { bytes: Uint8Array.of(0, 255, 16) } },
      { action: 'update', path: 'project.json', content: { text: '{}' }, lastCommitId: 'z' }, { action: 'delete', path: 'annotations/x.json' },
    ] })).toBe('abc');
    expect(sent).toEqual({ url: 'https://gitlab.com/api/v4/projects/7/repository/commits', body: {
      branch: 'couplet', commit_message: 'm', start_sha: 'f'.repeat(40), start_project: 1, force: true,
      actions: [
        { action: 'create', file_path: 'assets/a.wav', content: 'AP8Q', encoding: 'base64' },
        { action: 'update', file_path: 'project.json', content: '{}', last_commit_id: 'z' }, { action: 'delete', file_path: 'annotations/x.json' },
      ],
    } });
  });
  it('lit un projet public sans jeton ni en-tête d\'autorisation', async () => {
    let headers: unknown;
    const api = new GitLabApi('gitlab.com', async () => null, async (_, init) => { headers = init!.headers; return reply(200, []); });
    await api.listBranches(1);
    expect(headers).toEqual({});
  });
  it('réessaie après 429, pas après une écriture en échec 500', async () => {
    let n = 0;
    const limited = new GitLabApi('gitlab.com', async () => 't', async () => (++n === 1 ? reply(429, {}, { 'Retry-After': '0.01' }) : reply(200, { id: 1, username: 'a', name: 'A' })));
    expect((await limited.currentUser()).username).toBe('a');
    let m = 0;
    const broken = new GitLabApi('gitlab.com', async () => 't', async () => { m++; return reply(500, {}); });
    await expect(broken.commit(1, { branch: 'main', message: '', actions: [] })).rejects.toThrow(/500/);
    expect(m).toBe(1);
  });
  it('n\'accepte que HTTPS', () => {
    expect(normalizeHost('gitlab.com/')).toBe('https://gitlab.com');
    expect(() => normalizeHost('http://gitlab.com')).toThrow(/https/);
    expect(() => normalizeHost('javascript://x')).toThrow();
    expect(normalizeHost('https://git.exemple.fr/gitlab/')).toBe('https://git.exemple.fr/gitlab');
  });
  it('calcule le défi PKCE de la RFC 7636', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('calcule le même identifiant de blob que Git', async () => {
    expect(await gitBlobId('hello\n')).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
    expect(safeFileName('Éà ../Voix (2)')).toBe('Ea-.-Voix-2');
  });
});
