import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { env } from './env';
import type { Bundle } from './models';

export async function ensureDirs(): Promise<void> {
  await fsp.mkdir(env.storageDir, { recursive: true });
  await fsp.mkdir(env.tempDir, { recursive: true });
}

export const blobPath = (relative: string) => path.join(env.storageDir, relative);
export const tempPath = (relative: string) => path.join(env.tempDir, relative);

/**
 * Turn a browser-supplied relative path into something safe to store and to
 * place inside a zip: no absolute paths, no `..`, no drive letters, no
 * control characters, and no Windows-reserved names.
 */
export function sanitizeRelPath(input: string, fallback = 'file'): string {
  // keep paths comfortably below filesystem limits; cutting one can leave a
  // `..` or half an emoji at the end, so the result is cleaned again
  return cleanPath(cleanPath(String(input || '')).slice(0, 400)) || fallback;
}

function cleanPath(input: string): string {
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  return input
    // characters that vanish go first: removed later, they could turn
    // something harmless into `..`
    .replace(/[\p{Surrogate}\u0000-\u001f\u007f]/gu, '')
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) =>
      segment
        .replace(/^[a-zA-Z]:$/, '')
        .replace(/[<>:"|?*]/g, '_')
        .replace(/[.\s]+$/, '')
        .trim(),
    )
    .filter((segment) => segment.length > 0)
    .map((segment) => (reserved.test(segment.split('.')[0]!) ? `_${segment}` : segment))
    .join('/');
}

/**
 * Create (or reuse) a sparse file of the exact final size so chunks can be
 * written in parallel at their own offsets.
 *
 * Opened 'r+' / 'w+' rather than 'a+' on purpose: Windows refuses ftruncate
 * on an append-mode descriptor with EPERM.
 */
export async function allocate(absPath: string, size: number): Promise<void> {
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  const handle = await openForWrite(absPath);
  try {
    const stat = await handle.stat();
    if (stat.size !== size) await handle.truncate(size);
  } finally {
    await handle.close();
  }
}

function openForWrite(absPath: string) {
  return fsp.open(absPath, 'r+').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return fsp.open(absPath, 'w+');
    throw err;
  });
}

/**
 * Stream a request body straight onto disk at `offset`.
 * Returns the number of bytes actually written.
 */
export async function writeChunkAt(
  absPath: string,
  offset: number,
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<number> {
  if (!body) return 0;
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  const handle = await openForWrite(absPath);

  let written = 0;
  try {
    const reader = body.getReader();
    let cursor = offset;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      written += value.byteLength;
      if (written > limit) {
        await reader.cancel('chunk too large').catch(() => {});
        throw new ChunkTooLarge();
      }
      // a nearly full disk may take only part of a write
      for (let sent = 0; sent < value.byteLength; ) {
        const { bytesWritten } = await handle.write(value, sent, value.byteLength - sent, cursor);
        if (!bytesWritten) throw new Error('disk refused the write');
        sent += bytesWritten;
        cursor += bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
  return written;
}

export class ChunkTooLarge extends Error {
  constructor() {
    super('chunk exceeds the allowed size');
    this.name = 'ChunkTooLarge';
  }
}

export async function moveInto(fromAbs: string, toAbs: string): Promise<void> {
  await fsp.mkdir(path.dirname(toAbs), { recursive: true });
  try {
    await fsp.rename(fromAbs, toAbs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM') throw err;
    // different volume (or Windows being Windows): fall back to a copy
    await fsp.cp(fromAbs, toAbs, { recursive: true, force: true });
    await fsp.rm(fromAbs, { recursive: true, force: true });
  }
}

export async function removeDir(absPath: string): Promise<void> {
  await fsp.rm(absPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
}

export async function dirSize(absPath: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else {
        const stat = await fsp.stat(full).catch(() => null);
        if (stat) total += stat.size;
      }
    }
  };
  await walk(absPath);
  return total;
}

/* Directories being sent right now. The janitor waits for them, so a download
   that started in time is never cut short by its own expiry. */
const busy = new Map<string, { count: number; since: number }>();
const LONGEST_DOWNLOAD = 12 * 60 * 60 * 1000;

export function isBusy(dir: string): boolean {
  const entry = busy.get(dir);
  return !!entry && Date.now() - entry.since < LONGEST_DOWNLOAD;
}

function hold(dir: string, stream: Readable): void {
  busy.set(dir, { count: (busy.get(dir)?.count ?? 0) + 1, since: Date.now() });
  stream.once('close', () => {
    const entry = busy.get(dir);
    if (entry && (entry.count -= 1) <= 0) busy.delete(dir);
  });
}

/** A single file, optionally a byte range, as a web stream. */
export function fileWebStream(dir: string, absPath: string, start?: number, end?: number): ReadableStream<Uint8Array> {
  const node = fs.createReadStream(absPath, {
    start,
    end,
    highWaterMark: 1024 * 1024,
  });
  hold(dir, node);
  return Readable.toWeb(node) as ReadableStream<Uint8Array>;
}

/**
 * Zip a whole bundle on the fly. Stored (level 0) because these are
 * short-lived transfers: CPU time matters far more than a few saved bytes,
 * and most payloads are already-compressed media.
 */
export async function zipWebStream(bundle: Bundle): Promise<ReadableStream<Uint8Array>> {
  const { default: archiver } = await import('archiver');
  const archive = archiver('zip', { zlib: { level: 0 }, store: true, forceLocalTime: true });

  archive.on('warning', (err) => {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[kload] zip warning:', err);
  });
  archive.on('error', (err) => {
    // the visitor left before the end
    if (err.name !== 'AbortError') console.error('[kload] zip error:', err);
  });

  for (const file of bundle.files) {
    const abs = blobPath(file.blob);
    if (fs.existsSync(abs)) archive.file(abs, { name: file.path });
  }
  hold(bundle.dir, archive as unknown as Readable);
  // a visitor who closes the tab destroys the archive; that is not a crash
  archive.finalize().catch(() => {});
  return Readable.toWeb(archive as unknown as Readable) as ReadableStream<Uint8Array>;
}

