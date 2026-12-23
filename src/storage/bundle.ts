import { strFromU8, strToU8, unzip, zip, type AsyncZippable } from 'fflate';
import { canonicalStringify } from '../model/canonical';
import type { Workspace } from '../model/schema';
import { LIMITS, parseAnnotations, parseJson, parseProject } from '../model/validate';
import type { AssetStore } from './assets';

/** L'archive a la même arborescence que le dépôt Git : on peut la décompresser puis la pousser telle quelle. */
export async function exportBundle(ws: Workspace, store: AssetStore): Promise<{ bytes: Uint8Array; missing: string[] }> {
  // Date fixe : deux exports du même projet donnent la même archive.
  const mtime = new Date(1980, 0, 1);
  const files: AsyncZippable = { 'project.json': [strToU8(canonicalStringify(ws.project)), { mtime }] };
  for (const a of Object.values(ws.annotations)) files[`annotations/${a.id}.json`] = [strToU8(canonicalStringify(a)), { mtime }];
  const missing: string[] = [];
  for (const [sha, meta] of Object.entries(ws.project.assets)) {
    const bytes = await store.get(sha);
    if (bytes) files[`assets/${sha}.${meta.ext}`] = [bytes, { mtime, level: meta.ext === 'wav' ? 6 : 0 }];
    else missing.push(sha);
  }
  const bytes = await new Promise<Uint8Array>((resolve, reject) => zip(files, (e, d) => (e ? reject(e) : resolve(d))));
  return { bytes, missing };
}

const ENTRY = /^(project\.json|annotations\/[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.json|assets\/[0-9a-f]{64}\.[a-z0-9]{1,5})$/;
const MAX_TOTAL = 2 * 1024 * 1024 * 1024;

export async function importBundle(data: Uint8Array, store: AssetStore): Promise<Workspace> {
  let total = 0;
  let refused: string | null = null;
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(data, {
      filter: (f) => {
        // Liste blanche des chemins, et bornes contre les archives piégées.
        if (!ENTRY.test(f.name)) return false;
        const max = f.name.startsWith('assets/') ? LIMITS.assetBytes : LIMITS.jsonBytes;
        total += f.originalSize;
        if (f.originalSize > max || total > MAX_TOTAL) { refused ??= f.name; return false; }
        return true;
      },
    }, (e, d) => (e ? reject(new Error('Archive illisible')) : resolve(d)));
  });
  if (refused) throw new Error(`Archive refusée : ${refused} dépasse la taille admise.`);
  if (!files['project.json']) throw new Error('Archive refusée : project.json absent.');
  const project = parseProject(parseJson(strFromU8(files['project.json'])));
  const annotations = parseAnnotations(Object.fromEntries(
    Object.entries(files).filter(([n]) => n.startsWith('annotations/')).map(([n, b]) => [n, parseJson(strFromU8(b))]),
  ));
  for (const [name, bytes] of Object.entries(files)) {
    const sha = /^assets\/([0-9a-f]{64})\./.exec(name)?.[1];
    if (sha && project.assets[sha]) await store.putVerified(sha, bytes);
  }
  return { project, annotations };
}
