import { canonicalStringify } from '../model/canonical';
import type { AssetMeta, Sha256, Workspace } from '../model/schema';

/** Arborescence du dépôt. Voir docs/ARCHITECTURE.md. */

export const PROJECT_FILE = 'project.json';
export const annotationPath = (id: string): string => `annotations/${id}.json`;
export const assetPath = (sha: Sha256, meta: Pick<AssetMeta, 'ext'>): string => `assets/${sha}.${meta.ext}`;
export const pointerPath = (sha: Sha256, meta: Pick<AssetMeta, 'ext'>): string => `${assetPath(sha, meta)}.ptr.json`;

/**
 * `-merge` demande à Git de NE PAS fusionner `project.json` ligne à ligne : une fusion textuelle peut
 * réussir et donner un projet faux. Le conflit se résout dans FreeBand, par entité.
 */
export const GIT_ATTRIBUTES = `# Écrit par FreeBand
* text=auto eol=lf
project.json text eol=lf -merge
annotations/*.json text eol=lf
assets/*.ptr.json text eol=lf
assets/*.wav binary
assets/*.mp3 binary
assets/*.ogg binary
assets/*.opus binary
assets/*.flac binary
assets/*.m4a binary
assets/*.aac binary
assets/*.webm binary
`;

/** Fichiers texte versionnés, dans leur forme canonique. */
export function workspaceFiles(ws: Workspace): Map<string, string> {
  const files = new Map([[PROJECT_FILE, canonicalStringify(ws.project)]]);
  for (const a of Object.values(ws.annotations)) files.set(annotationPath(a.id), canonicalStringify(a));
  return files;
}

/** Identifiant Git d'un contenu : compare un fichier local et distant sans téléchargement. */
export async function gitBlobId(content: string | Uint8Array): Promise<string> {
  const body = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SECRET = /\bgl(?:pat|oas|rt|dt|ft|cbt|ptt|soat|agent)-[A-Za-z0-9_-]{20,}/;

/** Dernier filet : un jeton collé par erreur dans un nom ou un commentaire bloque l'envoi. */
export function assertNoSecret(text: string): void {
  if (SECRET.test(text)) throw new Error('Envoi bloqué : un jeton GitLab apparaît dans le projet ou un commentaire. Retirez-le, puis révoquez-le.');
}
