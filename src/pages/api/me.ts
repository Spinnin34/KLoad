import type { APIRoute } from 'astro';
import { authConfigured, env, maxUploadBytesFor } from '~/lib/env';
import { json } from '~/lib/http';

export const prerender = false;

export const GET: APIRoute = async ({ locals }) => {
  const signedIn = !!locals.user;
  return json({
    ok: true,
    user: locals.user,
    sso: { ready: authConfigured, provider: env.auth.providerName },
    limits: {
      maxUploadBytes: maxUploadBytesFor(signedIn),
      unlimited: maxUploadBytesFor(signedIn) === 0,
      anonMaxUploadBytes: env.anonMaxUploadBytes,
      maxFilesPerBundle: env.maxFilesPerBundle,
      minTtlHours: env.minTtlHours,
      maxTtlHours: env.maxTtlHours,
      defaultTtlHours: env.defaultTtlHours,
    },
  });
};
