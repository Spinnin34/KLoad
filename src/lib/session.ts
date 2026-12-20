import type { AstroCookies } from 'astro';
import { authConfigured, env } from './env';
import { signPayload, verifyPayload } from './crypto';
import type { SessionUser } from './models';

const SESSION_COOKIE = 'kload_session';
const GRANT_COOKIE = 'kload_grant';
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const GRANT_TTL = 60 * 60 * 12;

const base = {
  path: '/',
  httpOnly: true,
  sameSite: 'lax',
  secure: false,
} as const;

function cookieOptions(secure: boolean) {
  return { ...base, secure };
}

export function readUser(cookies: AstroCookies): SessionUser | null {
  if (!authConfigured) return null;
  const session = verifyPayload<{ issuer: string; user: SessionUser }>(cookies.get(SESSION_COOKIE)?.value);
  return session?.issuer === env.auth.issuer && session.user?.sub ? session.user : null;
}

export function writeUser(cookies: AstroCookies, user: SessionUser, secure: boolean): void {
  cookies.set(SESSION_COOKIE, signPayload({ issuer: env.auth.issuer, user }, SESSION_TTL), {
    ...cookieOptions(secure),
    maxAge: SESSION_TTL,
  });
}

export function clearUser(cookies: AstroCookies, secure: boolean): void {
  cookies.delete(SESSION_COOKIE, cookieOptions(secure));
}

/* ── per-bundle access grants ──────────────────────────────────────────── */

/** Which gate a visitor has already cleared: "c" = code, "p" = password. */
export type GateFlag = 'c' | 'p';
type Grants = Record<string, string>;

function readGrants(cookies: AstroCookies): Grants {
  return verifyPayload<Grants>(cookies.get(GRANT_COOKIE)?.value) ?? {};
}

/** Remember that this visitor cleared one of a bundle's gates. */
export function grantAccess(
  cookies: AstroCookies,
  slug: string,
  flags: GateFlag[],
  secure: boolean,
): void {
  const current = readGrants(cookies);
  const merged = new Set<string>([...(current[slug] ?? '').split(''), ...flags]);
  merged.delete('');

  // keep only the 24 most recent slugs so the cookie cannot grow without bound
  const next: Grants = { [slug]: [...merged].sort().join('') };
  let kept = 0;
  for (const [key, value] of Object.entries(current)) {
    if (key === slug || kept >= 23) continue;
    next[key] = value;
    kept += 1;
  }

  cookies.set(GRANT_COOKIE, signPayload(next, GRANT_TTL), {
    ...cookieOptions(secure),
    maxAge: GRANT_TTL,
  });
}

/** True when every gate in `required` has already been cleared for this slug. */
export function hasGrant(cookies: AstroCookies, slug: string, required: GateFlag[]): boolean {
  if (required.length === 0) return true;
  const cleared = readGrants(cookies)[slug] ?? '';
  return required.every((flag) => cleared.includes(flag));
}

export { SESSION_COOKIE, GRANT_COOKIE };
