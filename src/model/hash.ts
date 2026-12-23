import { canonicalStringify } from './canonical';
import type { Workspace } from './schema';

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** Empreinte d'un état complet (projet + annotations) : identifie une base commune entre pairs. */
export function workspaceHash(ws: Workspace): Promise<string> {
  const notes = Object.keys(ws.annotations).sort().map((id) => canonicalStringify(ws.annotations[id]!));
  return sha256Hex(canonicalStringify(ws.project) + '\u0000' + notes.join('\u0000'));
}
