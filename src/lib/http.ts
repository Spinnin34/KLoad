import { env } from './env';
import { fingerprintIp } from './crypto';

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) =>
  json({ ok: false, error: message, ...extra }, status);

export const ok = (data: Record<string, unknown> = {}) => json({ ok: true, ...data });

/** A JSON object body, or an empty one for anything else a client may send. */
export async function readJson<T extends object>(request: Request): Promise<Partial<T>> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Partial<T>) : {};
}

export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Whether this request came in by the direct address instead of the site's. */
export const isDirect = (request: Request): boolean =>
  !!env.directUrl && request.headers.get('host')?.toLowerCase() === new URL(env.directUrl).host;

export function clientIp(request: Request, fallback?: string | null): string {
  if (env.trustProxy) {
    // without Cloudflare in between, anyone could write these two themselves
    if (!isDirect(request)) {
      const cf = request.headers.get('cf-connecting-ip');
      if (cf) return cf.trim();
      const real = request.headers.get('x-real-ip');
      if (real) return real.trim();
    }
    // the proxy appends the address it saw; anything before it was sent by the
    // client and could be made up to dodge the rate limits
    const forwarded = request.headers.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',').at(-1)!.trim();
  }
  return fallback || '0.0.0.0';
}

export const ipHashOf = (request: Request, fallback?: string | null) =>
  fingerprintIp(clientIp(request, fallback));

export function isSecureRequest(request: Request, url: URL): boolean {
  if (url.protocol === 'https:') return true;
  return (request.headers.get('x-forwarded-proto') || '').split(',')[0]?.trim() === 'https';
}

/* ── tiny in-memory rate limiter ───────────────────────────────────────── */

const buckets = new Map<string, { tokens: number; refilled: number }>();

export function rateLimit(key: string, capacity: number, perSeconds: number): boolean {
  const now = Date.now();
  const rate = capacity / (perSeconds * 1000);
  const bucket = buckets.get(key) ?? { tokens: capacity, refilled: now };
  bucket.tokens = Math.min(capacity, bucket.tokens + (now - bucket.refilled) * rate);
  bucket.refilled = now;

  if (bucket.tokens < 1) {
    buckets.set(key, bucket);
    return false;
  }
  bucket.tokens -= 1;
  buckets.set(key, bucket);

  if (buckets.size > 8000) {
    for (const [k, v] of buckets) {
      if (now - v.refilled > 10 * 60 * 1000) buckets.delete(k);
    }
  }
  return true;
}

/** RFC 5987 + plain fallback, so unicode filenames survive every browser. */
export function contentDisposition(filename: string, type: 'attachment' | 'inline' = 'attachment'): string {
  // headers only carry ASCII; half an emoji cannot be encoded at all
  const plain = filename.replace(/[^\x20-\x7e]+|["\\]/g, '_');
  const encoded = encodeURIComponent(filename.replace(/\p{Surrogate}/gu, '')).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
  return `${type}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
