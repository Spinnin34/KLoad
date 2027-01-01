import { defineMiddleware } from 'astro:middleware';
import './lib/backpressure';
import { startJanitor } from './lib/cleanup';
import { allowSite, guardDirect } from './lib/direct';
import { authConfigured } from './lib/env';
import { isDirect } from './lib/http';
import { readUser } from './lib/session';

// Fires once per server process, on the first request.
startJanitor();

export const onRequest = defineMiddleware(async (context, next) => {
  context.locals.user = readUser(context.cookies);
  context.locals.ssoReady = authConfigured;

  const direct = isDirect(context.request);
  const response = (direct && guardDirect(context.request, context.url)) || (await next());
  if (direct) allowSite(response);

  if (context.locals.user || /^\/(api\/auth|d)\//.test(context.url.pathname)) {
    response.headers.set('cache-control', 'private, no-store');
  }
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('permissions-policy', 'interest-cohort=(), browsing-topics=()');
  return response;
});
