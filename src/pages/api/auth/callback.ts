import type { APIRoute } from 'astro';
import { authConfigured, env } from '~/lib/env';
import { type Flow, resolveUser } from '~/lib/oidc';
import { safeEqual, verifyPayload } from '~/lib/crypto';
import { isSecureRequest } from '~/lib/http';
import { writeUser } from '~/lib/session';
import { FLOW_COOKIE } from './login';

export const prerender = false;


const bail = (reason: string) => new Response(null, {
  status: 302,
  headers: { location: `/?auth_error=${encodeURIComponent(reason)}`, 'cache-control': 'no-store' },
});

export const GET: APIRoute = async ({ request, url, cookies }) => {
  if (!authConfigured) return bail('sso_disabled');

  const secure = env.siteUrl.startsWith('https://') || isSecureRequest(request, url);
  const flow = verifyPayload<Flow>(cookies.get(FLOW_COOKIE)?.value);
  cookies.delete(FLOW_COOKIE, { path: '/', secure });

  const error = url.searchParams.get('error');
  if (error) return bail('cancelled');

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) return bail('missing_code');
  if (!flow || !safeEqual(state, flow.state)) return bail('state_mismatch');

  try {
    const user = await resolveUser(url, flow);
    writeUser(cookies, user, secure);
  } catch {
    return bail('exchange_failed');
  }

  const next = flow.next?.startsWith('/') && !flow.next.startsWith('//') ? flow.next : '/';
  return new Response(null, {
    status: 302,
    headers: { location: next, 'cache-control': 'no-store' },
  });
};

