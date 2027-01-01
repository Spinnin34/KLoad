import fsp from 'node:fs/promises';
import { bundles } from './db';
import { contentDisposition } from './http';
import { blobPath, fileWebStream, zipWebStream } from './storage';
import type { Bundle, BundleFile } from './models';

/** Parse a single-range `Range: bytes=…` header against a known size. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, rawStart, rawEnd] = match;
  let start: number;
  let end: number;

  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

/** A later piece of a download already under way, not a new one. */
export function isContinuation(request: Request): boolean {
  const range = request.headers.get('range');
  return !!range && !/^bytes=0-/.test(range.trim());
}

/**
 * Count this request as a download; false when none are left.
 *
 * Checking and counting are one database operation, so simultaneous requests
 * cannot share the last one. Resuming at a later byte is still the same
 * download, unless the bundle has a limit: those are served whole.
 */
export async function claimDownload(bundle: Bundle, request: Request): Promise<boolean> {
  if (request.method !== 'GET') return true;
  if (bundle.maxDownloads == null && isContinuation(request)) return true;

  const col = await bundles();
  const { matchedCount } = await col.updateOne(
    {
      slug: bundle.slug,
      $or: [{ maxDownloads: null }, { $expr: { $lt: ['$downloads', '$maxDownloads'] } }],
    },
    { $inc: { downloads: 1 } },
  );
  return matchedCount > 0;
}

// no SVG: opened on this origin it could run scripts as whoever is signed in
const SAFE_INLINE = /^(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm)|audio\/(mpeg|ogg|wav|webm)|text\/plain|application\/pdf)$/;

/** Stream one file out of a bundle, honouring Range requests. */
export async function serveFile(
  bundle: Bundle,
  file: BundleFile,
  request: Request,
  { inline = false }: { inline?: boolean } = {},
): Promise<Response> {
  const abs = blobPath(file.blob);
  const stat = await fsp.stat(abs).catch(() => null);
  if (!stat?.isFile()) return new Response('Archivo no encontrado', { status: 404 });

  const type = file.type && SAFE_INLINE.test(file.type) ? file.type : 'application/octet-stream';
  const disposition = inline && SAFE_INLINE.test(file.type || '') ? 'inline' : 'attachment';

  const headers = new Headers({
    'content-type': type,
    'content-disposition': contentDisposition(file.name, disposition),
    'accept-ranges': bundle.maxDownloads == null ? 'bytes' : 'none',
    'cache-control': 'private, max-age=0, must-revalidate',
    'x-content-type-options': 'nosniff',
  });

  const range = bundle.maxDownloads == null ? parseRange(request.headers.get('range'), stat.size) : null;
  if (range) {
    headers.set('content-range', `bytes ${range.start}-${range.end}/${stat.size}`);
    headers.set('content-length', String(range.end - range.start + 1));
    if (request.method === 'HEAD') return new Response(null, { status: 206, headers });
    return new Response(fileWebStream(bundle.dir, abs, range.start, range.end), { status: 206, headers });
  }

  headers.set('content-length', String(stat.size));
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(fileWebStream(bundle.dir, abs), { status: 200, headers });
}

/** Stream a whole bundle as a zip, built on the fly. */
export async function serveZip(bundle: Bundle, request: Request): Promise<Response> {
  const base = bundle.name.replace(/\.(zip|tar|gz)$/i, '') || 'kload';
  const headers = new Headers({
    'content-type': 'application/zip',
    'content-disposition': contentDisposition(`${base}.zip`),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });

  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(await zipWebStream(bundle), { status: 200, headers });
}
