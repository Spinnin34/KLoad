import type { APIRoute } from 'astro';
import { bundles } from '~/lib/db';
import { verifyPayload } from '~/lib/crypto';
import { fail, ok, readJson, text } from '~/lib/http';
import { blobPath, removeDir } from '~/lib/storage';

export const prerender = false;

/**
 * DELETE /api/bundle/<slug>
 *
 * Two ways in: the signed "manage" token handed back at upload time (works for
 * anonymous uploaders too), or being the signed-in owner. The token travels in
 * the x-kload-manage header or the JSON body, never in the URL, which ends up in
 * histories and proxy logs.
 */
export const DELETE: APIRoute = async ({ params, request, locals }) => {
  const slug = params.slug ?? '';
  if (!slug) return fail('Falta el enlace.');

  const token =
    request.headers.get('x-kload-manage') ??
    text((await readJson<{ manage: string }>(request)).manage);

  const claim = verifyPayload<{ slug: string }>(token);
  const col = await bundles();
  const bundle = await col.findOne({ slug }, { projection: { dir: 1, ownerId: 1 } });
  if (!bundle) return fail('Este enlace ya no existe.', 404);

  const byToken = claim?.slug === slug;
  const byOwner = !!locals.user && !!bundle.ownerId && bundle.ownerId === locals.user.sub;
  if (!byToken && !byOwner) return fail('No tienes permiso para borrar esta subida.', 403);

  await removeDir(blobPath(bundle.dir));
  await col.deleteOne({ slug });
  return ok({ deleted: slug });
};
