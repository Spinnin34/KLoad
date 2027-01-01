import { afterAll, describe, expect, test } from 'bun:test';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { NodeApp } from 'astro/app/node';
import '../src/lib/backpressure';
import { parseRange } from '../src/lib/serve';
import { fileWebStream, isBusy, sanitizeRelPath } from '../src/lib/storage';
import { download } from '../src/scripts/parts';
import { readDrop } from '../src/scripts/transfer';

const closing: Array<() => unknown> = [];
afterAll(async () => { for (const close of closing) await close(); });

const MB = 1024 * 1024;

async function tempFile(size: number): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kload-'));
  closing.push(() => fsp.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'blob');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + (i >> 12)) % 251;
  await fsp.writeFile(file, bytes);
  return file;
}

/** The same path a real download takes: our reader, then Astro's writer. */
async function serve(respond: (req: http.IncomingMessage) => Response): Promise<number> {
  const server = http.createServer((req, res) => void NodeApp.writeResponse(respond(req), res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closing.unshift(() => { server.closeAllConnections?.(); server.close(); });
  return (server.address() as AddressInfo).port;
}

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 100 && !condition(); i += 1) await Bun.sleep(50);
  return condition();
};

describe('paths inside a zip', () => {
  test('characters that vanish cannot leave a traversal behind', () => {
    expect(sanitizeRelPath('a/..\ud800/..\ud800/evil.txt')).toBe('a/evil.txt');
    expect(sanitizeRelPath('a/.\ud800./evil.txt')).toBe('a/evil.txt');
    expect(sanitizeRelPath('a/.\u0000./evil.txt')).toBe('a/evil.txt');
    expect(sanitizeRelPath('a/..\u00a0/evil.txt')).toBe('a/evil.txt');
    expect(sanitizeRelPath('C\ud800:/evil.txt')).toBe('evil.txt');
  });

  test('neither can cutting a long path', () => {
    const cut = sanitizeRelPath(`${'x'.repeat(397)}/..secreto`);
    expect(cut).toBe('x'.repeat(397));
    expect(sanitizeRelPath(`${'x'.repeat(399)}🎉`)).toBe('x'.repeat(399));
  });

  test('emoji survive', () => {
    expect(sanitizeRelPath('fotos/🎉.txt')).toBe('fotos/🎉.txt');
  });
});

describe('a slow visitor', () => {
  test('is not read ahead of, and frees the file on leaving', async () => {
    const file = await tempFile(64 * MB);
    let read = 0;
    const port = await serve(() => new Response(
      fileWebStream('slow', file).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { read += chunk.length; controller.enqueue(chunk); },
      })),
    ));
    const socket = net.connect(port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
    socket.pause();
    expect(await until(() => read > 0)).toBe(true);
    await Bun.sleep(1000);
    expect(read).toBeLessThan(24 * MB); // what the sockets themselves hold
    socket.destroy();
    expect(await until(() => !isBusy('slow'))).toBe(true);
  });
});

describe('downloading in parts', () => {
  const run = (port: number, size: number, split = true, signal = new AbortController().signal) => {
    let last = 0;
    return download(`http://127.0.0.1:${port}/`, { size, split, signal, onProgress: (got) => (last = got) })
      .then(async (blob) => ({ bytes: Buffer.from(await blob.arrayBuffer()), last }));
  };

  test('puts the file back together, even when a part is cut', async () => {
    const size = 40 * MB + 123;
    const file = await tempFile(size);
    const ranges: string[] = [];
    let cut = false;
    const port = await serve((req) => {
      ranges.push(req.headers.range!);
      const { start, end } = parseRange(req.headers.range!, size)!;
      // the third part breaks off half way, once
      const broken = !cut && ranges.length === 3;
      cut ||= broken;
      return new Response(fileWebStream('parts', file, start, broken ? start + MB : end), { status: 206 });
    });
    const { bytes, last } = await run(port, size);
    expect(Buffer.compare(bytes, await fsp.readFile(file))).toBe(0);
    expect(last).toBe(size);
    expect(ranges).toHaveLength(9);
    // only one of them counts as a download
    expect(ranges.filter((range) => range.startsWith('bytes=0-'))).toHaveLength(1);
  });

  test('takes the whole file when the server will not split it', async () => {
    const size = 20 * MB;
    const file = await tempFile(size);
    let requests = 0;
    const port = await serve(() => { requests += 1; return new Response(fileWebStream('whole', file)); });
    const { bytes } = await run(port, size);
    expect(bytes.length).toBe(size);
    expect(requests).toBe(1);
  });

  test('a refusal is not repeated, and cancelling stops everything', async () => {
    let requests = 0;
    const port = await serve(() => { requests += 1; return new Response('no', { status: 410 }); });
    await expect(run(port, 20 * MB)).rejects.toThrow('ya no está disponible');
    expect(requests).toBe(1);
    await expect(run(port, 20 * MB, true, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('dropping a folder', () => {
  test('reports what the browser could not read', async () => {
    const file = (name: string, ok = true) => ({
      name, isFile: true,
      file: (yes: (f: File) => void, no: () => void) => (ok ? yes(new File(['x'], name)) : no()),
    });
    const folder = (name: string, children: unknown[], ok = true) => ({
      name, isFile: false,
      createReader: () => ({
        readEntries: (yes: (c: unknown[]) => void, no: () => void) => (ok ? yes(children.splice(0)) : no()),
      }),
    });
    const root = folder('fotos', [file('a.jpg'), file('b.jpg', false), folder('privado', [], false)]);
    const { items, unread } = await readDrop(
      { items: [{ webkitGetAsEntry: () => root }], files: [] } as unknown as DataTransfer, 100,
    );
    expect(items.map((item) => item.path)).toEqual(['fotos/a.jpg']);
    expect(unread).toEqual(['fotos/b.jpg', 'fotos/privado/']);
  });
});
