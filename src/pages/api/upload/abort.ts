import type { APIRoute } from 'astro';
import { uploadSessions } from '~/lib/db';
import { fail, ok, readJson, text } from '~/lib/http';
import { removeDir, tempPath } from '~/lib/storage';

export const prerender = false;

/** Lets the browser hand back disk space the moment a user cancels. */
export const POST: APIRoute = async ({ request, url }) => {
  let uploadId = url.searchParams.get('u') ?? '';
  if (!uploadId) {
    uploadId = text((await readJson<{ uploadId: string }>(request)).uploadId);
  }
  if (!uploadId) return fail('Falta el identificador de la subida.');

  const col = await uploadSessions();
  const session = await col.findOne({ uploadId, finished: false, publishing: { $ne: true } }, { projection: { dir: 1 } });
  if (!session) return ok({ removed: false });

  await removeDir(tempPath(session.dir));
  await col.deleteOne({ uploadId });
  return ok({ removed: true });
};
