import type { APIRoute } from 'astro';
import { bundles } from '~/lib/db';
import { env } from '~/lib/env';
import { downloadsLeft } from '~/lib/bundles';
import { fail, json } from '~/lib/http';

export const prerender = false;

/** Everything the signed-in user still has live. */
export const GET: APIRoute = async ({ locals }) => {
  const user = locals.user;
  if (!user) return fail('Inicia sesión para ver tus subidas.', 401);

  const col = await bundles();
  const rows = await col
    .find(
      { ownerId: user.sub, expiresAt: { $gt: new Date() } },
      {
        projection: {
          slug: 1, code: 1, name: 1, kind: 1, fileCount: 1, totalSize: 1,
          createdAt: 1, expiresAt: 1, downloads: 1, maxDownloads: 1,
          hasPassword: 1, requireCode: 1, _id: 0,
        },
        sort: { createdAt: -1 },
        limit: 200,
      },
    )
    .toArray();

  return json({
    ok: true,
    siteUrl: env.siteUrl,
    bundles: rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      downloadsLeft: downloadsLeft(row as never),
    })),
  });
};
