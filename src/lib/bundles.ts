import type { AstroCookies } from 'astro';
import { bundles } from './db';
import { newCode, newSlug, normalizeCode } from './ids';
import { verifyPassword } from './crypto';
import { hasGrant, type GateFlag } from './session';
import type { Bundle } from './models';

/** Which gates a bundle puts in front of its payload. */
export function gatesFor(bundle: Pick<Bundle, 'hasPassword' | 'requireCode'>): GateFlag[] {
  const gates: GateFlag[] = [];
  if (bundle.requireCode) gates.push('c');
  if (bundle.hasPassword) gates.push('p');
  return gates;
}

export function isUnlocked(cookies: AstroCookies, bundle: Bundle): boolean {
  return hasGrant(cookies, bundle.slug, gatesFor(bundle));
}

export async function findBySlug(slug: string): Promise<Bundle | null> {
  if (!slug || slug.length > 32) return null;
  const col = await bundles();
  const bundle = await col.findOne({ slug });
  if (!bundle) return null;
  if (bundle.expiresAt.getTime() <= Date.now()) return null;
  return bundle;
}

export async function findByCode(input: string): Promise<Bundle | null> {
  const code = normalizeCode(input);
  if (!code) return null;
  const col = await bundles();
  const bundle = await col.findOne({ code });
  if (!bundle) return null;
  if (bundle.expiresAt.getTime() <= Date.now()) return null;
  return bundle;
}

export async function checkPassword(bundle: Bundle, password: string): Promise<boolean> {
  if (!bundle.hasPassword) return true;
  if (!bundle.passwordHash || !bundle.passwordSalt) return false;
  return verifyPassword(password, bundle.passwordHash, bundle.passwordSalt);
}

/** Reserve a slug + code pair that is guaranteed free. */
export async function reserveIdentifiers(): Promise<{ slug: string; code: string }> {
  const col = await bundles();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const slug = newSlug(10 + Math.floor(attempt / 4));
    const code = newCode();
    const clash = await col.countDocuments({ $or: [{ slug }, { code }] }, { limit: 1 });
    if (!clash) return { slug, code };
  }
  throw new Error('could not reserve a free slug/code pair');
}

export function downloadsLeft(bundle: Bundle): number | null {
  if (bundle.maxDownloads == null) return null;
  return Math.max(0, bundle.maxDownloads - bundle.downloads);
}

export function isDepleted(bundle: Bundle): boolean {
  const left = downloadsLeft(bundle);
  return left != null && left <= 0;
}

/** The shape handed to the browser — never leaks hashes or disk paths. */
export function publicView(bundle: Bundle, unlocked: boolean) {
  const base = {
    slug: bundle.slug,
    kind: bundle.kind,
    hasPassword: bundle.hasPassword,
    requireCode: bundle.requireCode,
    createdAt: bundle.createdAt.toISOString(),
    expiresAt: bundle.expiresAt.toISOString(),
    ttlHours: bundle.ttlHours,
    downloads: bundle.downloads,
    downloadsLeft: downloadsLeft(bundle),
    locked: !unlocked,
  };
  if (!unlocked) return base;
  return {
    ...base,
    name: bundle.name,
    fileCount: bundle.fileCount,
    totalSize: bundle.totalSize,
    owner: bundle.ownerName,
    files: bundle.files.map((file) => ({
      id: file.id,
      path: file.path,
      name: file.name,
      size: file.size,
      type: file.type,
    })),
  };
}
