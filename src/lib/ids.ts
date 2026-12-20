import crypto from 'node:crypto';

/** url-safe, no look-alikes (no 0/O/1/l/I) */
const SLUG_ALPHABET = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
/** letters only, no I/O — the 6-char code the user types by hand */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function pick(alphabet: string, length: number): string {
  const out: string[] = [];
  const bytes = crypto.randomBytes(length * 2);
  let i = 0;
  while (out.length < length) {
    const b = bytes[i++ % bytes.length];
    // rejection sampling keeps the distribution flat
    if (b < 256 - (256 % alphabet.length)) out.push(alphabet[b % alphabet.length]);
    else if (i > length * 8) out.push(alphabet[crypto.randomInt(alphabet.length)]);
  }
  return out.join('');
}

export const newSlug = (length = 10) => pick(SLUG_ALPHABET, length);
export const newCode = () => pick(CODE_ALPHABET, 6);
export const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');

/** Accepts "abc def", "abc-def", lowercase… and returns the canonical form. */
export function normalizeCode(input: string): string | null {
  const cleaned = (input || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (cleaned.length !== 6) return null;
  for (const ch of cleaned) if (!CODE_ALPHABET.includes(ch)) return null;
  return cleaned;
}

export { CODE_ALPHABET };
