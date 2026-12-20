import type { APIRoute } from 'astro';
import { stats } from '~/lib/cleanup';
import { json } from '~/lib/http';

export const prerender = false;

/** Tiny public counter for the landing page. */
export const GET: APIRoute = async () => {
  try {
    const snapshot = await stats();
    return json({ ok: true, ...snapshot }, 200, { 'cache-control': 'public, max-age=15' });
  } catch {
    return json({ ok: false, bundles: 0, files: 0, bytes: 0 }, 200);
  }
};
