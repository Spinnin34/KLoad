import type { APIRoute } from 'astro';
import { isSecureRequest, ok } from '~/lib/http';
import { clearUser } from '~/lib/session';

export const prerender = false;

const handler: APIRoute = async ({ request, url, cookies }) => {
  clearUser(cookies, isSecureRequest(request, url));
  if (request.headers.get('accept')?.includes('text/html')) {
    return new Response(null, { status: 303, headers: { location: '/' } });
  }
  return ok({ user: null });
};

export const POST = handler;
// a plain link or an image on another site must not be able to sign anyone out
export const GET: APIRoute = ({ redirect }) => redirect('/', 302);
