import type { APIRoute } from 'astro';

export const prerender = false;

/** Lets a page find out whether the direct address can be reached from here. */
export const GET: APIRoute = () => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
