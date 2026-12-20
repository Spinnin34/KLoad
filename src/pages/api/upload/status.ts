import type { APIRoute } from 'astro';
import { uploadSessions } from '~/lib/db';
import { fail, json } from '~/lib/http';

export const prerender = false;

/**
 * GET /api/upload/status?u=<uploadId>
 *
 * Reports which chunks already landed, so an interrupted upload resumes
 * instead of starting over.
 */
export const GET: APIRoute = async ({ url }) => {
  const uploadId = url.searchParams.get('u') ?? '';
  if (!uploadId) return fail('Falta el identificador de la subida.');

  const col = await uploadSessions();
  const session = await col.findOne({ uploadId }, { projection: { files: 1, finished: 1 } });
  if (!session) return fail('Esta subida ya no existe.', 410);

  return json({
    ok: true,
    finished: session.finished,
    files: session.files.map((file) => ({
      id: file.id,
      size: file.size,
      chunk: file.chunk,
      parts: file.parts,
      total: file.size === 0 ? 0 : Math.ceil(file.size / file.chunk),
    })),
  });
};
