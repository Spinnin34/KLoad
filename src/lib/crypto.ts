import crypto from 'node:crypto';
import { env } from './env';

const SCRYPT_KEYLEN = 32;
const SCRYPT_OPTS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function randomHex(bytes = 16): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt);
  return { hash, salt };
}

export async function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  const candidate = await scrypt(password, salt);
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function scrypt(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize('NFKC'), salt, SCRYPT_KEYLEN, SCRYPT_OPTS, (err, key) => {
      if (err) reject(err);
      else resolve(key.toString('hex'));
    });
  });
}

/** Constant-time string compare for codes / tokens. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function hmac(value: string, secret: string = env.sessionSecret): string {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

/** Short, non-reversible fingerprint of an IP — used only for rate limiting. */
export function fingerprintIp(ip: string): string {
  return crypto.createHmac('sha256', env.codePepper).update(ip).digest('hex').slice(0, 24);
}

/** Sign an arbitrary JSON payload into a tamper-proof, url-safe token. */
export function signPayload(payload: unknown, ttlSeconds: number): string {
  const body = {
    d: payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const data = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  return `${data}.${hmac(data)}`;
}

export function verifyPayload<T>(token: string | undefined | null): T | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!safeEqual(sig, hmac(data))) return null;
  try {
    const body = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (typeof body.exp !== 'number' || body.exp * 1000 < Date.now()) return null;
    return body.d as T;
  } catch {
    return null;
  }
}
