import type { APIRoute } from 'astro';
import { authConfigured, env } from '~/lib/env';
import { authorizeUrl, newFlow } from '~/lib/oidc';
import { signPayload } from '~/lib/crypto';

import { fail, isSecureRequest } from '~/lib/http';

export const prerender = false;

const FLOW_COOKIE = 'kload_oauth';

export const GET: APIRoute = async ({ request, url, cookies, redirect }) => {
  if (!authConfigured) {
    return fail(`El acceso con ${env.auth.providerName} no está configurado en este servidor.`, 503);
  }

  const flow = newFlow(url.searchParams.get('next') || '/');

  cookies.set(FLOW_COOKIE, signPayload(flow, 600), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: env.siteUrl.startsWith('https://') || isSecureRequest(request, url),
    maxAge: 600,
  });

  try {
    return redirect(await authorizeUrl(flow), 302);
  } catch {
    return redirect('/?auth_error=unavailable', 302);
  }
};

export { FLOW_COOKIE };

