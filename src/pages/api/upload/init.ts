import type { APIRoute } from 'astro';
import path from 'node:path';
import { uploadSessions } from '~/lib/db';
import { clampTtlHours, env, maxUploadBytesFor } from '~/lib/env';
import { hashPassword } from '~/lib/crypto';
import { newId } from '~/lib/ids';
import { fail, ipHashOf, ok, rateLimit, readJson } from '~/lib/http';
import { allocate, ensureDirs, removeDir, sanitizeRelPath, tempPath } from '~/lib/storage';
import type { PendingFile, UploadSession } from '~/lib/models';

export const prerender = false;

interface IncomingFile {
  path?: string;
  name?: string;
  size?: number;
  type?: string;
}

interface InitBody {
  kind?: 'file' | 'folder';
  name?: string;
  ttlHours?: number;
  password?: string;
  requireCode?: boolean;
  maxDownloads?: number | null;
  files?: IncomingFile[];
}

/**
 * Chunks are sized so that no file ever needs more than ~2000 of them: the
 * list of received chunk indexes lives in the upload session document, and
 * this keeps it small whether the upload is 2 MB or 200 GB.
 */
const MAX_PARTS_PER_FILE = 2000;

function chunkSizeFor(size: number): number {
  let chunk = env.chunkSize;
  while (size / chunk > MAX_PARTS_PER_FILE) chunk *= 2;
  return chunk;
}

export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  const ipHash = ipHashOf(request, clientAddress);
  if (!rateLimit(`init:${ipHash}`, 30, 60)) {
    return fail('Demasiadas subidas seguidas. Espera un momento.', 429);
  }

  const body = await readJson<InitBody>(request);
  const incoming = Array.isArray(body.files) ? body.files : [];
  if (incoming.length === 0) return fail('No has seleccionado ningún archivo.');
  if (incoming.length > env.maxFilesPerBundle) {
    return fail(`Demasiados archivos: el máximo por subida es ${env.maxFilesPerBundle}.`, 413);
  }

  const user = locals.user;
  const signedIn = !!user;
  const quota = maxUploadBytesFor(signedIn);

  /* ── validate and normalise every entry ── */
  const seen = new Set<string>();
  const files: PendingFile[] = [];
  let totalSize = 0;

  for (const entry of incoming) {
    const size = Number(entry?.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      return fail('Tamaño de archivo inválido.');
    }
    if (env.maxFileBytes > 0 && size > env.maxFileBytes) {
      return fail('Uno de los archivos supera el tamaño máximo permitido.', 413);
    }

    let rel = sanitizeRelPath(entry.path || entry.name || 'archivo');
    // de-duplicate colliding paths instead of overwriting
    if (seen.has(rel.toLowerCase())) {
      const ext = path.extname(rel);
      rel = `${rel.slice(0, rel.length - ext.length)}-${newId(3)}${ext}`;
    }
    seen.add(rel.toLowerCase());

    totalSize += size;
    files.push({
      id: newId(8),
      path: rel,
      name: path.posix.basename(rel) || 'archivo',
      size,
      type: typeof entry.type === 'string' ? entry.type.slice(0, 160) : '',
      blob: '',
      chunk: chunkSizeFor(size),
      parts: [],
    });
  }

  if (quota > 0 && totalSize > quota) {
    return fail(
      signedIn
        ? 'Esta subida supera tu límite de cuenta.'
        : `Sin iniciar sesión el máximo son ${Math.round(quota / 1048576)} MB. Entra con ${env.auth.providerName} para subir sin límite.`,
      413,
      { quota, totalSize, needsAuth: !signedIn },
    );
  }

  /* ── build the session ── */
  const uploadId = newId(16);
  const dir = uploadId;
  for (const file of files) file.blob = path.posix.join(dir, file.id);

  const kind: 'file' | 'folder' = body.kind === 'folder' || files.length > 1 ? 'folder' : 'file';
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  const name = (rawName || files[0]!.name).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180).replace(/\p{Surrogate}/gu, '');

  const ttlHours = clampTtlHours(Number(body.ttlHours));
  const password = typeof body.password === 'string' ? body.password : '';
  const credentials = password ? await hashPassword(password) : null;

  const maxDownloads =
    body.maxDownloads == null || !Number.isFinite(Number(body.maxDownloads))
      ? null
      : Math.max(1, Math.min(100_000, Math.floor(Number(body.maxDownloads))));

  const now = new Date();
  const session: UploadSession = {
    uploadId,
    dir,
    kind,
    name,
    files,
    totalSize,
    ttlHours,
    hasPassword: !!credentials,
    passwordHash: credentials?.hash,
    passwordSalt: credentials?.salt,
    requireCode: body.requireCode === true,
    maxDownloads,
    ownerId: user?.sub ?? null,
    ownerName: user?.name ?? null,
    ipHash,
    createdAt: now,
    staleAt: new Date(now.getTime() + env.orphanTtlMinutes * 60 * 1000),
    finished: false,
  };

  await ensureDirs();
  const col = await uploadSessions();
  await col.insertOne(session);

  // pre-allocate so chunks can be written at their final offsets, in parallel
  try {
    await Promise.all(files.map((file) => allocate(tempPath(file.blob), file.size)));
  } catch (err) {
    console.error('[kload] could not allocate upload:', err);
    await removeDir(tempPath(dir)).catch(() => {});
    await col.deleteOne({ uploadId });
    return fail('El servidor no tiene espacio para esta subida.', 507);
  }

  return ok({
    uploadId,
    chunkSize: env.chunkSize,
    ttlHours,
    files: files.map((file) => ({
      id: file.id,
      path: file.path,
      size: file.size,
      chunk: file.chunk,
    })),
  });
};
