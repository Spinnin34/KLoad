import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AstroCookies } from 'astro';
import { env } from '../src/lib/env';
import { allowSite, directDownload, guardDirect, mayDownload } from '../src/lib/direct';
import { clientIp, isDirect } from '../src/lib/http';
import { signPayload, verifyPayload } from '../src/lib/crypto';
import { download } from '../src/scripts/parts';
import { reach } from '../src/scripts/route';
import type { Bundle } from '../src/lib/models';

const live = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const before = { ...env };
beforeAll(() => Object.assign(live, { directUrl: 'https://directo.test:8443', siteUrl: 'https://kload.test', trustProxy: true }));
afterAll(() => Object.assign(live, before));

const noCookies = { get: () => undefined } as unknown as AstroCookies;
const ask = (path: string, init: RequestInit & { host?: string } = {}) => {
  const url = new URL(path, 'http://localhost');
  return { url, request: new Request(url, { ...init, headers: { host: init.host ?? 'directo.test:8443', ...(init.headers as object) } }) };
};
const guard = (path: string, method = 'GET') => {
  const { request, url } = ask(path, { method });
  return guardDirect(request, url);
};

describe('the direct address', () => {
  test('is told apart by host', () => {
    expect(isDirect(ask('/').request)).toBe(true);
    expect(isDirect(ask('/', { host: 'kload.test' }).request)).toBe(false);
    live.directUrl = '';
    expect(isDirect(ask('/').request)).toBe(false);
    live.directUrl = 'https://directo.test:8443';
  });

  test('moves files and nothing else', () => {
    for (const path of ['/dl/abc', '/dl/abc/f/1', '/api/ping', '/api/upload/chunk']) expect(guard(path)).toBeNull();
    expect(guard('/d/abc?x=1')?.headers.get('location')).toBe('https://kload.test/d/abc?x=1');
    expect(guard('/api/auth/login')?.status).toBe(302);
    for (const path of ['/api/unlock', '/api/resolve', '/api/upload/init']) expect(guard(path, 'POST')?.status).toBe(404);
    expect(guard('/api/bundle/abc', 'DELETE')?.status).toBe(404);
  });

  test('can be read by the site only', () => {
    expect(guard('/api/upload/chunk', 'OPTIONS')?.headers.get('access-control-allow-headers')).toContain('x-kload-offset');
    const response = new Response();
    allowSite(response);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://kload.test');
    expect(response.headers.has('access-control-allow-credentials')).toBe(false);
  });

  test('does not believe addresses a visitor could make up', () => {
    const headers = { 'cf-connecting-ip': '1.1.1.1', 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3, 9.9.9.9' };
    expect(clientIp(ask('/', { headers }).request)).toBe('9.9.9.9');
    expect(clientIp(ask('/', { headers, host: 'kload.test' }).request)).toBe('1.1.1.1');
  });
});

describe('download tickets', () => {
  const locked = { slug: 'abc', hasPassword: true, requireCode: false } as Bundle;

  test('open their own bundle, and no other', () => {
    const url = new URL(directDownload(locked, '/dl/abc')!);
    expect(url.origin + url.pathname).toBe('https://directo.test:8443/dl/abc');
    expect(mayDownload(noCookies, url, locked)).toBe(true);
    expect(mayDownload(noCookies, url, { ...locked, slug: 'otro' })).toBe(false);
    expect(mayDownload(noCookies, new URL('https://x/dl/abc'), locked)).toBe(false);
    expect(mayDownload(noCookies, new URL(`https://x/?t=${signPayload({ download: 'abc' }, -5)}`), locked)).toBe(false);
  });

  test('cannot delete it, nor can the deleting token download', () => {
    const ticket = new URL(directDownload(locked, '/dl/abc')!).searchParams.get('t');
    expect(verifyPayload<{ slug?: string }>(ticket)?.slug).toBeUndefined();
    expect(mayDownload(noCookies, new URL(`https://x/?t=${signPayload({ slug: 'abc' }, 60)}`), locked)).toBe(false);
  });

  test('are only made when there is something to open', () => {
    expect(directDownload({ ...locked, hasPassword: false }, '/dl/abc')).toBe('https://directo.test:8443/dl/abc');
  });
});

describe('when the direct address is down', () => {
  test('the site is used instead', async () => {
    const dead = 'http://127.0.0.1:9'; // nothing listens on the discard port
    expect(await reach(dead)).toBe('');
    expect(await reach('')).toBe('');

    const server = Bun.serve({ port: 0, fetch: () => new Response('hola') });
    const blob = await download(`${dead}/x`, {
      size: 4, split: true, signal: new AbortController().signal, onProgress: () => {}, fallback: server.url.href,
    });
    expect(await blob.text()).toBe('hola');
    server.stop(true);
  });

  test('a download it was half way through goes on from the same byte', async () => {
    const size = 12e6;
    const bytes = new Uint8Array(size).map((_, i) => i % 251);
    const slice = (req: Request) => {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(req.headers.get('range')!)!.map(Number);
      return [start!, end! + 1] as const;
    };
    let broken = false;
    const direct = Bun.serve({
      port: 0,
      fetch(req) {
        const [start, end] = slice(req);
        // the second part stops short, and from then on nothing answers
        if (start !== 4e6 || broken) return new Response(bytes.slice(start, end), { status: 206 });
        broken = true;
        setTimeout(() => direct.stop(true), 300);
        return new Response(bytes.slice(start, start + 1e6), { status: 206 });
      },
    });
    const resumed: number[] = [];
    const site = Bun.serve({
      port: 0,
      fetch(req) {
        const [start, end] = slice(req);
        resumed.push(start);
        return new Response(bytes.slice(start, end), { status: 206 });
      },
    });
    const blob = await download(direct.url.href, {
      size, split: true, signal: new AbortController().signal, onProgress: () => {}, fallback: site.url.href,
    });
    expect(Buffer.compare(Buffer.from(await blob.arrayBuffer()), Buffer.from(bytes))).toBe(0);
    expect(resumed).toEqual([5e6]);
    site.stop(true);
  });
});
