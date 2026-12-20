import type { APIRoute } from 'astro';
import { checkPassword, findBySlug, isDepleted, isUnlocked, publicView } from '~/lib/bundles';
import { normalizeCode } from '~/lib/ids';
import { safeEqual } from '~/lib/crypto';
import { fail, ipHashOf, isSecureRequest, json, rateLimit } from '~/lib/http';
import { grantAccess, hasGrant } from '~/lib/session';
import type { GateFlag } from '~/lib/session';

export const prerender = false;

/** POST /api/unlock  { slug, password?, code? } */
export const POST: APIRoute = async ({ request, url, cookies, clientAddress }) => {
  const ipHash = ipHashOf(request, clientAddress);

  const body = (await request.json().catch(() => ({}))) as {
    slug?: string;
    password?: string;
    code?: string;
  };
  const slug = (body.slug ?? '').trim();
  if (!slug) return fail('Falta el enlace.');

  if (!rateLimit(`unlock:${ipHash}:${slug}`, 10, 60)) {
    return fail('Demasiados intentos. Espera un minuto.', 429);
  }

  const bundle = await findBySlug(slug);
  if (!bundle || isDepleted(bundle)) return fail('Este enlace ya no existe.', 404);

  const cleared: GateFlag[] = [];

  if (bundle.requireCode && !hasGrant(cookies, slug, ['c'])) {
    const given = normalizeCode(body.code ?? '');
    if (given && safeEqual(given, bundle.code)) cleared.push('c');
    else return fail('Código incorrecto.', 403, { gate: 'code' });
  }

  if (bundle.hasPassword) {
    const password = body.password ?? '';
    if (!password) return fail('Falta la contraseña.', 422, { gate: 'password' });
    if (await checkPassword(bundle, password)) cleared.push('p');
    else return fail('Contraseña incorrecta.', 403, { gate: 'password' });
  }

  if (cleared.length) grantAccess(cookies, slug, cleared, isSecureRequest(request, url));

  const fresh = await findBySlug(slug);
  if (!fresh) return fail('Este enlace ya no existe.', 404);

  return json({ ok: true, bundle: publicView(fresh, isUnlocked(cookies, fresh)) });
};
