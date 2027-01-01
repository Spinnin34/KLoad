import type { APIRoute } from 'astro';
import { findBySlug, isDepleted } from '~/lib/bundles';
import { mayDownload } from '~/lib/direct';
import { ipHashOf, rateLimit } from '~/lib/http';
import { claimDownload, isContinuation, serveFile, serveZip } from '~/lib/serve';

export const prerender = false;

/**
 * GET /dl/<slug>
 *
 * One file streams straight through (with Range support so downloads resume
 * and media can seek); a folder is zipped on the fly, stored rather than
 * deflated, because these transfers are measured in seconds not bytes saved.
 */
const handler: APIRoute = async ({ params, request, url, cookies, redirect, clientAddress }) => {
  const slug = params.slug ?? '';
  const ipHash = ipHashOf(request, clientAddress);
  if (isContinuation(request) ? !rateLimit(`dlr:${ipHash}`, 900, 60) : !rateLimit(`dl:${ipHash}`, 120, 60)) {
    return new Response('Demasiadas descargas seguidas.', { status: 429 });
  }

  const bundle = await findBySlug(slug);
  if (!bundle) return new Response('Este enlace ya no existe o ha caducado.', { status: 404 });
  if (isDepleted(bundle)) return new Response('Este enlace agotó sus descargas.', { status: 410 });

  // locked bundles send the visitor back to the gate instead of leaking bytes
  if (!mayDownload(cookies, url, bundle)) return redirect(`/d/${slug}`, 302);

  if (!(await claimDownload(bundle, request))) return new Response('Este enlace agotó sus descargas.', { status: 410 });

  if (bundle.kind === 'file' && bundle.files.length === 1) {
    return serveFile(bundle, bundle.files[0]!, request);
  }
  return serveZip(bundle, request);
};

export const GET = handler;
export const HEAD = handler;
