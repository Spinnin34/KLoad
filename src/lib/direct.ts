/**
 * The direct address: an optional second host name that reaches this same
 * server without going through Cloudflare, used only to move file bytes.
 *
 * Its visitors have none of the site's cookies, and nothing in front of it
 * vouches for their headers, so it serves the few routes listed here and
 * nothing else. Everything still works through the main address without it.
 */
import type { AstroCookies } from 'astro';
import { gatesFor, isUnlocked } from './bundles';
import { signPayload, verifyPayload } from './crypto';
import { env } from './env';
import type { Bundle } from './models';

const ROUTES = /^\/(dl\/.+|api\/upload\/chunk|api\/ping)$/;
const TICKET_TTL = 60 * 60 * 12; // as long as the cookie it stands in for

const CORS = {
  'access-control-allow-methods': 'GET, HEAD, PUT',
  'access-control-allow-headers': 'content-type, range, x-kload-upload, x-kload-file, x-kload-offset',
  'access-control-max-age': '7200',
};

/** Answers for the direct address; null lets the request through to its route. */
export function guardDirect(request: Request, url: URL): Response | null {
  if (!ROUTES.test(url.pathname)) {
    return request.method === 'GET' || request.method === 'HEAD'
      ? new Response(null, { status: 302, headers: { location: `${env.siteUrl}${url.pathname}${url.search}` } })
      : new Response(null, { status: 404 });
  }
  return request.method === 'OPTIONS' ? new Response(null, { status: 204, headers: CORS }) : null;
}

/** Only the site's own pages may read what the direct address answers. */
export function allowSite(response: Response): void {
  response.headers.set('access-control-allow-origin', new URL(env.siteUrl).origin);
}

/**
 * Where to download `path` directly. A locked bundle needs a ticket, because
 * the cookie that opened it stays behind. It is part of the address since the
 * browser's own download manager sends nothing else; `download` rather than
 * `slug` keeps it from passing for the token that deletes the bundle.
 */
export function directDownload(bundle: Bundle, path: string): string | undefined {
  if (!env.directUrl) return undefined;
  const ticket = gatesFor(bundle).length ? `?t=${signPayload({ download: bundle.slug }, TICKET_TTL)}` : '';
  return `${env.directUrl}${path}${ticket}`;
}

export function mayDownload(cookies: AstroCookies, url: URL, bundle: Bundle): boolean {
  return isUnlocked(cookies, bundle)
    || verifyPayload<{ download?: string }>(url.searchParams.get('t'))?.download === bundle.slug;
}
