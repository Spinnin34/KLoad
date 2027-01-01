import type { APIRoute } from 'astro';
import { findBySlug, isDepleted } from '~/lib/bundles';
import { mayDownload } from '~/lib/direct';
import { ipHashOf, rateLimit } from '~/lib/http';
import { claimDownload, isContinuation, serveFile } from '~/lib/serve';

export const prerender = false;

/** GET /dl/<slug>/f/<fileId> — pull a single file out of a folder bundle. */
const handler: APIRoute = async ({ params, request, url, cookies, redirect, clientAddress }) => {
  const slug = params.slug ?? '';
  const id = params.id ?? '';

  const ipHash = ipHashOf(request, clientAddress);
  if (isContinuation(request) ? !rateLimit(`dlr:${ipHash}`, 900, 60) : !rateLimit(`dlf:${ipHash}`, 300, 60)) {
    return new Response('Demasiadas descargas seguidas.', { status: 429 });
  }

  const bundle = await findBySlug(slug);
  if (!bundle) return new Response('Este enlace ya no existe o ha caducado.', { status: 404 });
  if (isDepleted(bundle)) return new Response('Este enlace agotó sus descargas.', { status: 410 });
  if (!mayDownload(cookies, url, bundle)) return redirect(`/d/${slug}`, 302);

  const file = bundle.files.find((candidate) => candidate.id === id);
  if (!file) return new Response('Archivo no encontrado.', { status: 404 });

  if (!(await claimDownload(bundle, request))) return new Response('Este enlace agotó sus descargas.', { status: 410 });

  return serveFile(bundle, file, request, { inline: url.searchParams.has('view') });
};

export const GET = handler;
export const HEAD = handler;
