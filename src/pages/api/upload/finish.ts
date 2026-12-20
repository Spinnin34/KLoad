import type { APIRoute } from 'astro';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { bundles, uploadSessions } from '~/lib/db';
import { env } from '~/lib/env';
import { newId } from '~/lib/ids';
import { signPayload } from '~/lib/crypto';
import { reserveIdentifiers } from '~/lib/bundles';
import { fail, ok, readJson, text } from '~/lib/http';
import { blobPath, moveInto, removeDir, tempPath } from '~/lib/storage';
import type { Bundle, BundleFile } from '~/lib/models';

export const prerender = false;

/** Every chunk of every file must be accounted for before a bundle goes live. */
function missingChunks(size: number, chunk: number, parts: number[]): number[] {
  if (size === 0) return [];
  const total = Math.ceil(size / chunk);
  const present = new Set(parts);
  const missing: number[] = [];
  for (let index = 0; index < total; index += 1) {
    if (!present.has(index)) missing.push(index);
  }
  return missing;
}

export const POST: APIRoute = async ({ request, url }) => {
  let uploadId = url.searchParams.get('u') ?? '';
  if (!uploadId) {
    uploadId = text((await readJson<{ uploadId: string }>(request)).uploadId);
  }
  if (!uploadId) return fail('Falta el identificador de la subida.');

  const sessions = await uploadSessions();
  const session = await sessions.findOne({ uploadId });
  if (!session) return fail('Esta subida ya no existe.', 410);
  // the first answer may have been lost on the way; give the same one
  if (session.finished) return session.receipt ? ok(session.receipt) : fail('Esta subida ya se completó.', 409);

  /* ── verify the payload is whole ── */
  const incomplete: Array<{ path: string; missing: number }> = [];
  for (const file of session.files) {
    const missing = missingChunks(file.size, file.chunk, file.parts ?? []);
    if (missing.length) incomplete.push({ path: file.path, missing: missing.length });
  }
  if (incomplete.length) {
    return fail('Faltan fragmentos por subir.', 409, { incomplete });
  }

  /* ── publish, once ── */
  const { slug, code } = await reserveIdentifiers();
  const dir = newId(16);
  const claim = await sessions.updateOne(
    { uploadId, finished: false, publishing: { $ne: true } },
    { $set: { publishing: true } },
  );
  if (!claim.modifiedCount) return fail('La subida se está terminando de guardar.', 503);


  try {
    // a fresh date: until it is in the database, an old one looks like a stray
    await fsp.utimes(tempPath(session.dir), new Date(), new Date());
    await moveInto(tempPath(session.dir), blobPath(dir));
  } catch (err) {
    console.error('[kload] could not move upload into storage:', err);
    await sessions.updateOne({ uploadId }, { $set: { publishing: false } });
    return fail('No se pudo guardar la subida.', 500);
  }

  const files: BundleFile[] = session.files.map((file) => ({
    id: file.id,
    path: file.path,
    name: file.name,
    size: file.size,
    type: file.type,
    blob: path.posix.join(dir, file.id),
  }));

  const now = new Date();
  const bundle: Bundle = {
    slug,
    code,
    kind: session.kind,
    name: session.name,
    files,
    fileCount: files.length,
    totalSize: session.totalSize,
    hasPassword: session.hasPassword,
    passwordHash: session.passwordHash,
    passwordSalt: session.passwordSalt,
    requireCode: session.requireCode,
    createdAt: now,
    expiresAt: new Date(now.getTime() + session.ttlHours * 3600 * 1000),
    ttlHours: session.ttlHours,
    downloads: 0,
    maxDownloads: session.maxDownloads,
    ownerId: session.ownerId,
    ownerName: session.ownerName,
    ipHash: session.ipHash,
    dir,
  };

  const col = await bundles();
  try {
    await col.insertOne(bundle);
  } catch (err) {
    await removeDir(blobPath(dir));
    await sessions.deleteOne({ uploadId });
    console.error('[kload] bundle insert failed:', err);
    return fail('No se pudo registrar la subida.', 500);
  }

  const receipt = {
    slug,
    code,
    url: `${env.siteUrl}/d/${slug}`,
    // lets the uploader delete their own bundle early, signed-in or not
    manage: signPayload({ slug }, session.ttlHours * 3600),
    expiresAt: bundle.expiresAt.toISOString(),
    ttlHours: bundle.ttlHours,
    name: bundle.name,
    kind: bundle.kind,
    fileCount: bundle.fileCount,
    totalSize: bundle.totalSize,
    hasPassword: bundle.hasPassword,
    requireCode: bundle.requireCode,
  };
  await sessions.updateOne(
    { uploadId },
    { $set: { finished: true, files: [], receipt, staleAt: new Date(Date.now() + 60 * 60 * 1000) } },
  );
  return ok(receipt);
};
