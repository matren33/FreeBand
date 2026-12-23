const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** Identifiant court et aléatoire (60 bits) : deux auteurs hors ligne n'entrent pas en collision. */
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31];
  return `${prefix}_${out}`;
}
