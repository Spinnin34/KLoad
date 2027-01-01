/**
 * Runtime configuration.
 *
 * Everything is read from `process.env` (never `import.meta.env`) so the
 * compiled bundle stays portable: the same `dist/` can be dropped on a
 * Pterodactyl server and configured purely through the panel's variables
 * or a `.env` file next to it.
 */
import fs from 'node:fs';
import path from 'node:path';

function loadDotEnv() {
  const candidates = [
    process.env.KLOAD_ENV_FILE,
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
  ].filter(Boolean) as string[];

  for (const file of candidates) {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (key in process.env) continue; // real env always wins
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    break;
  }
}
loadDotEnv();

const str = (key: string, fallback = '') => (process.env[key] ?? fallback).trim();
const num = (key: string, fallback: number) => {
  // panels pass unset variables as empty strings, and Number('') is 0
  const raw = str(key);
  const v = Number(raw);
  return raw && Number.isFinite(v) ? v : fallback;
};
const bool = (key: string, fallback = false) => {
  const v = str(key).toLowerCase();
  if (!v) return fallback;
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
};

const APP_ROOT = process.env.KLOAD_ROOT ? path.resolve(process.env.KLOAD_ROOT) : process.cwd();
const resolveDir = (p: string) => (path.isAbsolute(p) ? p : path.resolve(APP_ROOT, p));

/** An origin and nothing more; anything else would only produce broken links. */
function origin(key: string): string {
  const raw = str(key);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol)) return url.origin;
  } catch { /* reported below */ }
  console.error(`[kload] ${key} is not a valid address and will be ignored: ${raw}`);
  return '';
}

export const env = {
  appRoot: APP_ROOT,
  host: str('HOST', '0.0.0.0'),
  // Pterodactyl hands the allocated port down as SERVER_PORT
  port: num('PORT', num('SERVER_PORT', 4321)),
  siteUrl: str('PUBLIC_SITE_URL', 'http://localhost:4321').replace(/\/+$/, ''),
  // the same server without Cloudflare in between; empty to do without it
  directUrl: origin('DIRECT_URL'),

  mongoUri: str('MONGODB_URI', 'mongodb://127.0.0.1:27017/kload'),
  mongoDb: str('MONGODB_DB', 'kload'),

  storageDir: resolveDir(str('STORAGE_DIR', './data/blobs')),
  tempDir: resolveDir(str('TEMP_DIR', './data/tmp')),

  anonMaxUploadBytes: num('ANON_MAX_UPLOAD_BYTES', 104_857_600),
  userMaxUploadBytes: num('USER_MAX_UPLOAD_BYTES', 0),
  maxFileBytes: num('MAX_FILE_BYTES', 0),
  maxFilesPerBundle: num('MAX_FILES_PER_BUNDLE', 2000),
  chunkSize: num('CHUNK_SIZE', 8_388_608),

  minTtlHours: num('MIN_TTL_HOURS', 1),
  maxTtlHours: num('MAX_TTL_HOURS', 24),
  defaultTtlHours: num('DEFAULT_TTL_HOURS', 6),

  cleanupIntervalSeconds: num('CLEANUP_INTERVAL_SECONDS', 60),
  orphanTtlMinutes: num('ORPHAN_TTL_MINUTES', 180),
  diskBudgetBytes: num('DISK_BUDGET_BYTES', 0),

  sessionSecret: str('SESSION_SECRET', 'kload-dev-secret-change-me'),
  codePepper: str('CODE_PEPPER', 'kload-dev-pepper'),
  trustProxy: bool('TRUST_PROXY', false),

  auth: {
    enabled: bool('AUTH_ENABLED', false),
    providerName: str('AUTH_PROVIDER_NAME', 'karmancosid'),
    issuer: str('AUTH_ISSUER').replace(/\/+$/, ''),
    clientId: str('AUTH_CLIENT_ID'),
    clientSecret: str('AUTH_CLIENT_SECRET'),
    scopes: str('AUTH_SCOPES', 'openid profile'),
    redirectPath: str('AUTH_REDIRECT_PATH', '/api/auth/callback'),
  },
} as const;

/** Auth is only usable once a client id and at least one endpoint source exist. */
export const authConfigured =
  env.auth.enabled &&
  !!env.auth.clientId &&
  !!env.auth.clientSecret && !!env.auth.issuer && env.sessionSecret.length >= 32;

export function maxUploadBytesFor(signedIn: boolean): number {
  return signedIn ? env.userMaxUploadBytes : env.anonMaxUploadBytes;
}

export function clampTtlHours(hours: number): number {
  if (!Number.isFinite(hours)) return env.defaultTtlHours;
  return Math.min(env.maxTtlHours, Math.max(env.minTtlHours, Math.round(hours)));
}
