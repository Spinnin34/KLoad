import type { APIRoute } from 'astro';
import { uploadSessions } from '~/lib/db';
import { env } from '~/lib/env';
import { fail, ok } from '~/lib/http';
import { ChunkTooLarge, tempPath, writeChunkAt } from '~/lib/storage';

export const prerender = false;

/**
 * PUT /api/upload/chunk
 *   x-kload-upload: <uploadId>   x-kload-file: <fileId>   x-kload-offset: <bytes>
 *
 * Headers rather than a query string, so the address never changes and a browser
 * uploading to the direct address asks for permission once, not per chunk. The
 * query (?u=&f=&o=) is still understood.
 *
 * The body is piped straight from the socket onto disk at `offset`, so memory
 * use stays flat no matter how large the upload is, and several chunks of the
 * same file can land in parallel. Each accepted chunk records its index, which
 * is what `finish` later verifies and what `status` uses to resume.
 */
export const PUT: APIRoute = async ({ request, url }) => {
  const param = (header: string, query: string) => request.headers.get(header) ?? url.searchParams.get(query);
  const uploadId = param('x-kload-upload', 'u') ?? '';
  const fileId = param('x-kload-file', 'f') ?? '';
  const offset = Number(param('x-kload-offset', 'o') ?? '0');

  if (!uploadId || !fileId) return fail('Faltan parámetros de la subida.');
  if (!Number.isInteger(offset) || offset < 0) return fail('Offset inválido.');

  const col = await uploadSessions();
  const session = await col.findOne(
    { uploadId, finished: false },
    // only this file: a folder's whole list is far larger than many of its chunks
    { projection: { files: { $elemMatch: { id: fileId } } } },
  );
  if (!session) return fail('Esta subida ya no existe. Vuelve a empezar.', 410);

  const file = session.files?.find((candidate) => candidate.id === fileId);
  if (!file) return fail('Archivo desconocido en esta subida.', 404);

  if (offset >= file.size && file.size > 0) return fail('Offset fuera de rango.', 416);
  if (offset % file.chunk !== 0) return fail('El offset no cae en un límite de fragmento.', 400);

  const index = offset / file.chunk;
  const expected = Math.min(file.chunk, file.size - offset);

  try {
    const written = await writeChunkAt(tempPath(file.blob), offset, request.body, expected);
    if (written !== expected) {
      return fail(`Fragmento incompleto: ${written} de ${expected} bytes.`, 400);
    }

    await col.updateOne(
      { uploadId },
      {
        $addToSet: { 'files.$[target].parts': index },
        $set: { staleAt: new Date(Date.now() + env.orphanTtlMinutes * 60 * 1000) },
      },
      { arrayFilters: [{ 'target.id': fileId }] },
    );

    return ok({ written, index });
  } catch (err) {
    if (err instanceof ChunkTooLarge) return fail('Fragmento demasiado grande.', 413);
    console.error('[kload] chunk write failed:', err);
    return fail('No se pudo escribir el fragmento.', 500);
  }
};
