import { describe, expect, mock, test } from 'bun:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sanitizeRelPath, allocate, writeChunkAt, ChunkTooLarge } from '../src/lib/storage';
import { parseRange } from '../src/lib/serve';
import { newCode, newSlug, normalizeCode, CODE_ALPHABET } from '../src/lib/ids';
import { hashPassword, verifyPassword, signPayload, verifyPayload } from '../src/lib/crypto';
import { formatBytes, formatDuration } from '../src/lib/format';

describe('path sanitising', () => {
  test('strips traversal and absolute paths', () => {
    expect(sanitizeRelPath('../../etc/passwd')).toBe('etc/passwd');
    expect(sanitizeRelPath('/etc/passwd')).toBe('etc/passwd');
    expect(sanitizeRelPath('C:\\Windows\\System32\\cmd.exe')).toBe('Windows/System32/cmd.exe');
    expect(sanitizeRelPath('a/../../../b')).toBe('a/b');
    expect(sanitizeRelPath('....//....//x')).toBe('x');
  });

  test('keeps legitimate nested paths intact', () => {
    expect(sanitizeRelPath('proyecto/src/índice.ts')).toBe('proyecto/src/índice.ts');
    expect(sanitizeRelPath('fotos/2026/foto 1.jpg')).toBe('fotos/2026/foto 1.jpg');
  });

  test('neutralises windows-hostile names', () => {
    expect(sanitizeRelPath('CON.txt')).toBe('_CON.txt');
    expect(sanitizeRelPath('a<b>c:d|e?f*g.txt')).toBe('a_b_c_d_e_f_g.txt');
    expect(sanitizeRelPath('trailing   ')).toBe('trailing');
  });

  test('never returns empty', () => {
    expect(sanitizeRelPath('')).toBe('file');
    expect(sanitizeRelPath('../..')).toBe('file');
    expect(sanitizeRelPath('...')).toBe('file');
  });
});

describe('range parsing', () => {
  test('handles the usual forms', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange('bytes=-200', 1000)).toEqual({ start: 800, end: 999 });
    expect(parseRange('bytes=0-5000', 1000)).toEqual({ start: 0, end: 999 });
  });

  test('rejects nonsense', () => {
    expect(parseRange(null, 1000)).toBeNull();
    expect(parseRange('bytes=1000-', 1000)).toBeNull();
    expect(parseRange('bytes=200-100', 1000)).toBeNull();
    expect(parseRange('items=0-10', 1000)).toBeNull();
    expect(parseRange('bytes=-0', 1000)).toBeNull();
  });
});

describe('codes and slugs', () => {
  test('codes are six letters from the safe alphabet', () => {
    for (let i = 0; i < 300; i += 1) {
      const code = newCode();
      expect(code).toHaveLength(6);
      for (const char of code) expect(CODE_ALPHABET).toContain(char);
    }
  });

  test('normalises what people actually type', () => {
    expect(normalizeCode('abc def')).toBe('ABCDEF');
    expect(normalizeCode('ABC-DEF')).toBe('ABCDEF');
    expect(normalizeCode('  abcdef  ')).toBe('ABCDEF');
    expect(normalizeCode('ABCDE')).toBeNull();
    expect(normalizeCode('ABCDEI')).toBeNull(); // I is not in the alphabet
    expect(normalizeCode('123456')).toBeNull();
  });

  test('slugs do not collide in bulk', () => {
    const seen = new Set(Array.from({ length: 5000 }, () => newSlug()));
    expect(seen.size).toBe(5000);
  });
});

describe('passwords and signed payloads', () => {
  test('round-trips a password', async () => {
    const { hash, salt } = await hashPassword('contraseña con ñ y emoji 🔐');
    expect(await verifyPassword('contraseña con ñ y emoji 🔐', hash, salt)).toBe(true);
    expect(await verifyPassword('otra cosa', hash, salt)).toBe(false);
  });

  test('signed payloads reject tampering and expiry', () => {
    const token = signPayload({ slug: 'abc' }, 60);
    expect(verifyPayload<{ slug: string }>(token)?.slug).toBe('abc');

    const [data, sig] = token.split('.');
    expect(verifyPayload(`${data}x.${sig}`)).toBeNull();
    expect(verifyPayload(`${data}.${sig}x`)).toBeNull();
    expect(verifyPayload(undefined)).toBeNull();
    expect(verifyPayload(signPayload({ a: 1 }, -10))).toBeNull();
  });
});

describe('chunked writes land at the right offsets', () => {
  const stream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        // deliberately split, to mimic a real socket
        controller.enqueue(bytes.slice(0, Math.floor(bytes.length / 2)));
        controller.enqueue(bytes.slice(Math.floor(bytes.length / 2)));
        controller.close();
      },
    });

  test('out-of-order chunks reassemble byte for byte', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kload-'));
    const file = path.join(dir, 'blob');

    const chunk = 1024;
    const total = chunk * 5 + 77;
    const source = new Uint8Array(total);
    for (let i = 0; i < total; i += 1) source[i] = i % 251;

    await allocate(file, total);
    expect((await fsp.stat(file)).size).toBe(total);

    // write the chunks in a shuffled order, as parallel uploads would
    for (const index of [3, 0, 5, 2, 4, 1]) {
      const start = index * chunk;
      const end = Math.min(total, start + chunk);
      const written = await writeChunkAt(file, start, stream(source.slice(start, end)), end - start);
      expect(written).toBe(end - start);
    }

    const result = new Uint8Array(await fsp.readFile(file));
    expect(result.length).toBe(total);
    expect(Buffer.compare(Buffer.from(result), Buffer.from(source))).toBe(0);

    await fsp.rm(dir, { recursive: true, force: true });
  });

  test('refuses a chunk that overruns its limit', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kload-'));
    const file = path.join(dir, 'blob');
    await allocate(file, 100);

    await expect(writeChunkAt(file, 0, stream(new Uint8Array(500)), 100)).rejects.toBeInstanceOf(
      ChunkTooLarge,
    );

    await fsp.rm(dir, { recursive: true, force: true });
  });
});

describe('formatting', () => {
  test('bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(104857600)).toBe('100 MB');
    expect(formatBytes(1536 * 1024 * 1024)).toBe('1,5 GB');
  });

  test('durations', () => {
    expect(formatDuration(-1)).toBe('nada');
    expect(formatDuration(45_000)).toBe('45 s');
    expect(formatDuration(90 * 60_000)).toBe('1 h 30 min');
    expect(formatDuration(24 * 3600_000)).toBe('24 h');
  });
});

describe('downloads in progress', () => {
  test('hold their directory until the stream closes, finished or abandoned', async () => {
    const { fileWebStream, isBusy } = await import('../src/lib/storage');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    const whole = fileWebStream('dir-a', import.meta.path);
    expect(isBusy('dir-a')).toBe(true);
    await new Response(whole).arrayBuffer();
    await settle();
    expect(isBusy('dir-a')).toBe(false);

    const dropped = fileWebStream('dir-b', import.meta.path);
    await dropped.cancel();
    await settle();
    expect(isBusy('dir-b')).toBe(false);
  });
});

describe('download names', () => {
  test('always fit in a header', async () => {
    const { contentDisposition } = await import('../src/lib/http');
    expect(contentDisposition('写真.txt')).toMatch(/^attachment; filename="_\.txt"/);
    expect(() => new Headers({ a: contentDisposition('roto\ud83c.txt') })).not.toThrow();
  });
});

describe('deleting with the manage token', () => {
  test('works from the header or the body, never from the URL', async () => {
    let deleted = 0;
    mock.module('../src/lib/db', () => ({
      bundles: async () => ({
        findOne: async () => ({ dir: 'test-no-such-dir', ownerId: null }),
        deleteOne: async () => { deleted += 1; },
      }),
    }));
    const { DELETE } = await import('../src/pages/api/bundle/[slug]');
    const token = signPayload({ slug: 'abc' }, 60);
    const call = async (query: string, headers: Record<string, string>, body: unknown) => {
      const url = new URL(`http://localhost/api/bundle/abc${query}`);
      const request = new Request(url, { method: 'DELETE', headers, body: JSON.stringify(body) });
      return (await DELETE({ params: { slug: 'abc' }, request, url, locals: { user: null } } as any)).status;
    };

    expect(await call(`?t=${encodeURIComponent(token)}`, {}, {})).toBe(403);
    expect(deleted).toBe(0);
    expect(await call('', { 'x-kload-manage': token }, {})).toBe(200);
    expect(await call('', {}, { manage: token })).toBe(200);
    expect(await call('', { 'x-kload-manage': signPayload({ slug: 'otro' }, 60) }, {})).toBe(403);
    expect(deleted).toBe(2);
  });
});
