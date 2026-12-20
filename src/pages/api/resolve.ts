import type { APIRoute } from 'astro';
import { findByCode, isDepleted, publicView } from '~/lib/bundles';
import { normalizeCode } from '~/lib/ids';
import { fail, ipHashOf, isSecureRequest, json, rateLimit } from '~/lib/http';
import { grantAccess } from '~/lib/session';

export const prerender = false;

/**
 * POST /api/resolve  { code: "ABCDEF" }
 *
 * Turns a hand-typed code into a link. Rate limited tightly: six letters out
 * of a 24-letter alphabet is 191 million combinations, and this keeps it that
 * way in practice too.
 */
export const POST: APIRoute = async ({ request, url, cookies, clientAddress }) => {
  const ipHash = ipHashOf(request, clientAddress);
  if (!rateLimit(`resolve:${ipHash}`, 12, 60)) {
    return fail('Demasiados intentos. Espera un minuto.', 429);
  }

  const body = (await request.json().catch(() => ({}))) as { code?: string };
  const code = normalizeCode(body.code ?? '');
  if (!code) return fail('El código son 6 letras.', 422);

  const bundle = await findByCode(code);
  if (!bundle || isDepleted(bundle)) return fail('Ese código no existe o ya ha caducado.', 404);

  // typing the code satisfies the code gate
  grantAccess(cookies, bundle.slug, ['c'], isSecureRequest(request, url));

  const unlocked = !bundle.hasPassword;
  return json({ ok: true, slug: bundle.slug, bundle: publicView(bundle, unlocked) });
};
