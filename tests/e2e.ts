/**
 * End-to-end exercise against a running KLoad and the real MongoDB.
 *
 *   BASE=http://localhost:4322 bun run tests/e2e.ts
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { env } from '../src/lib/env';

const BASE = process.env.BASE ?? 'http://localhost:4322';

let passed = 0;
let failed = 0;

function check(name: string, condition: unknown, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/* ── a cookie jar, so grants survive between requests ── */
class Jar {
  private jar = new Map<string, string>();

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    return cookie ? { ...extra, cookie } : extra;
  }

  absorb(res: Response) {
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(';');
      const eq = pair!.indexOf('=');
      if (eq > 0) this.jar.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    }
  }

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      redirect: 'manual',
      // the built server refuses anything that could be a cross-site form, so
      // every write names its type, as the site's own scripts do
      headers: this.headers({
        ...(init.method && init.method !== 'GET' ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string>),
      }),
    });
    this.absorb(res);
    return res;
  }
}

interface FileSpec { path: string; bytes: Uint8Array; type?: string }

async function upload(
  jar: Jar,
  files: FileSpec[],
  options: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const init = await jar.fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: options.name ?? files[0]!.path,
      ttlHours: options.ttlHours ?? 1,
      files: files.map((f) => ({ path: f.path, name: f.path, size: f.bytes.length, type: f.type ?? '' })),
      ...options,
    }),
  });
  const initBody = await init.json();
  if (!init.ok) return { status: init.status, body: initBody };

  uploads.push(initBody.uploadId);
  for (const [index, descriptor] of initBody.files.entries()) {
    const source = files[index]!.bytes;
    const chunk = descriptor.chunk as number;
    for (let offset = 0; offset < source.length; offset += chunk) {
      const slice = source.slice(offset, Math.min(source.length, offset + chunk));
      const res = await jar.fetch(
        `/api/upload/chunk?u=${initBody.uploadId}&f=${descriptor.id}&o=${offset}`,
        { method: 'PUT', body: slice, headers: { 'content-type': 'application/octet-stream' } },
      );
      if (!res.ok) return { status: res.status, body: await res.json() };
    }
  }

  const finish = await jar.fetch(`/api/upload/finish?u=${initBody.uploadId}`, { method: 'POST' });
  const finishBody = await finish.json();
  if (finishBody.slug) created.push(finishBody.slug);
  return { status: finish.status, body: { ...finishBody, uploadId: initBody.uploadId } };
}

/** Slugs this run published, torn down at the end. */
const created: string[] = [];
const uploads: string[] = [];

const randomBytes = (n: number) => new Uint8Array(crypto.randomBytes(n));

/* ───────────────────────────────────────────────────────────────── */

console.log(`\nKLoad end-to-end · ${BASE}\n`);

/* 1 — plain multi-chunk upload and byte-exact download */
console.log('single file, several chunks');
{
  const jar = new Jar();
  const bytes = randomBytes(20 * 1024 * 1024 + 1234); // 3 chunks of 8 MiB + a tail
  const { status, body } = await upload(jar, [{ path: 'informe.bin', bytes }]);
  check('finish succeeded', status === 200 && body.ok, JSON.stringify(body).slice(0, 160));
  check('code is six letters', /^[A-HJ-NP-Z]{6}$/.test(body.code ?? ''), body.code);

  const res = await jar.fetch(`/dl/${body.slug}`);
  const got = new Uint8Array(await res.arrayBuffer());
  check('download is byte-for-byte identical', Buffer.compare(Buffer.from(got), Buffer.from(bytes)) === 0,
    `${got.length} vs ${bytes.length}`);
  check('content-length matches', res.headers.get('content-length') === String(bytes.length));

  const ranged = await jar.fetch(`/dl/${body.slug}`, { headers: { range: 'bytes=100-199' } });
  const slice = new Uint8Array(await ranged.arrayBuffer());
  check('range request returns 206 with the right 100 bytes',
    ranged.status === 206 && slice.length === 100 &&
    Buffer.compare(Buffer.from(slice), Buffer.from(bytes.slice(100, 200))) === 0);
}

/* 2 — the six-letter code */
console.log('\nsix-letter code');
{
  const jar = new Jar();
  const bytes = randomBytes(2048);
  const { body } = await upload(jar, [{ path: 'nota.txt', bytes }]);

  const fresh = new Jar();
  const res = await fresh.fetch('/api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: body.code.toLowerCase() }),
  });
  const resolved = await res.json();
  check('lowercase code resolves to the slug', resolved.ok && resolved.slug === body.slug);

  const bad = await fresh.fetch('/api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'ZZZZZZ' }),
  });
  check('an unknown code is rejected', bad.status === 404);

  const short = await fresh.fetch('/api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'ABC' }),
  });
  check('a malformed code is rejected', short.status === 422);
}

/* 3 — password gate */
console.log('\npassword');
{
  const jar = new Jar();
  const bytes = randomBytes(4096);
  const { body } = await upload(jar, [{ path: 'secreto.bin', bytes }], { password: 'contraseña-buena' });
  check('bundle reports a password', body.hasPassword === true);

  const stranger = new Jar();
  const blocked = await stranger.fetch(`/dl/${body.slug}`);
  check('download without the password redirects to the gate', blocked.status === 302);

  const wrong = await stranger.fetch('/api/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: body.slug, password: 'mala' }),
  });
  check('a wrong password is refused', wrong.status === 403);

  const right = await stranger.fetch('/api/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: body.slug, password: 'contraseña-buena' }),
  });
  check('the right password unlocks', right.status === 200);

  const got = new Uint8Array(await (await stranger.fetch(`/dl/${body.slug}`)).arrayBuffer());
  check('and the download then works', Buffer.compare(Buffer.from(got), Buffer.from(bytes)) === 0);
}

/* 4 — code-only gate: the link alone is not enough */
console.log('\ncode-only bundles');
{
  const jar = new Jar();
  const bytes = randomBytes(1024);
  const { body } = await upload(jar, [{ path: 'privado.bin', bytes }], { requireCode: true });

  const stranger = new Jar();
  const page = await stranger.fetch(`/d/${body.slug}`);
  const html = await page.text();
  check('the page does not leak the filename', !html.includes('privado.bin'));
  check('the download redirects away', (await stranger.fetch(`/dl/${body.slug}`)).status === 302);

  await stranger.fetch('/api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: body.code }),
  });
  const got = new Uint8Array(await (await stranger.fetch(`/dl/${body.slug}`)).arrayBuffer());
  check('typing the code opens it', Buffer.compare(Buffer.from(got), Buffer.from(bytes)) === 0);
}

/* 5 — folders */
console.log('\nfolder upload and zip');
{
  const jar = new Jar();
  const files: FileSpec[] = [
    { path: 'proyecto/README.md', bytes: new TextEncoder().encode('# hola') },
    { path: 'proyecto/src/index.ts', bytes: randomBytes(5000) },
    { path: 'proyecto/src/deep/nested/data.bin', bytes: randomBytes(9 * 1024 * 1024) },
    { path: 'proyecto/imágenes/foto ñ.jpg', bytes: randomBytes(2048) },
  ];
  const { status, body } = await upload(jar, files, { kind: 'folder', name: 'proyecto' });
  check('folder finishes', status === 200 && body.ok, JSON.stringify(body).slice(0, 160));
  check('file count is right', body.fileCount === 4, String(body.fileCount));
  check('total size is right', body.totalSize === files.reduce((s, f) => s + f.bytes.length, 0));

  const zip = Buffer.from(await (await jar.fetch(`/dl/${body.slug}`)).arrayBuffer());
  check('zip has the local-file signature', zip.subarray(0, 4).toString('hex') === '504b0304');
  // zip filenames are raw UTF-8 bytes, so compare bytes rather than a decode
  for (const file of files) {
    check(`zip contains ${file.path}`, zip.includes(Buffer.from(file.path, 'utf8')));
  }
  // the real question is whether a standard unzip recovers the names, so ask one
  {
    const tmp = path.join(os.tmpdir(), `kload-e2e-${Date.now()}.zip`);
    await fsp.writeFile(tmp, zip);
    const probe = spawnSync(
      'python',
      ['-c', 'import sys,zipfile;[print(n) for n in zipfile.ZipFile(sys.argv[1]).namelist()]', tmp],
      { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
    );
    const listed = (probe.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
    check(
      'a standard unzip recovers every path, accents included',
      files.every((f) => listed.includes(f.path)),
      `${probe.status === 0 ? listed.join(' | ') : 'python unavailable: ' + probe.stderr}`,
    );
    await fsp.rm(tmp, { force: true });
  }

  // a single file out of the bundle
  const page = await jar.fetch(`/d/${body.slug}`);
  const html = await page.text();
  const id = /\/dl\/[^/]+\/f\/([a-f0-9]+)/.exec(html)?.[1];
  check('the page links individual files', !!id);
  if (id) {
    const one = await jar.fetch(`/dl/${body.slug}/f/${id}`);
    check('an individual file downloads', one.status === 200 && Number(one.headers.get('content-length')) > 0);
  }
}

/* 6 — download limit */
console.log('\ndownload limit');
{
  const jar = new Jar();
  const { body } = await upload(jar, [{ path: 'unavez.bin', bytes: randomBytes(512) }], { maxDownloads: 1 });
  check('first download works', (await jar.fetch(`/dl/${body.slug}`)).status === 200);
  check('second download is gone', (await jar.fetch(`/dl/${body.slug}`)).status === 410);
}

/* 7 — an incomplete upload cannot be published */
console.log('\nincomplete uploads');
{
  const jar = new Jar();
  const size = 20 * 1024 * 1024;
  const init = await jar.fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'medias.bin', ttlHours: 1, files: [{ path: 'medias.bin', size, type: '' }] }),
  });
  const body = await init.json();
  const descriptor = body.files[0];

  // send only the first chunk
  await jar.fetch(`/api/upload/chunk?u=${body.uploadId}&f=${descriptor.id}&o=0`, {
    method: 'PUT',
    body: randomBytes(descriptor.chunk),
  });

  const status = await (await jar.fetch(`/api/upload/status?u=${body.uploadId}`)).json();
  check('status reports 1 of 3 chunks', status.files[0].parts.length === 1 && status.files[0].total === 3,
    JSON.stringify(status.files?.[0]));

  const finish = await jar.fetch(`/api/upload/finish?u=${body.uploadId}`, { method: 'POST' });
  const finishBody = await finish.json();
  check('finish refuses an incomplete upload', finish.status === 409 && finishBody.incomplete?.length === 1);

  const aborted = await jar.fetch(`/api/upload/abort?u=${body.uploadId}`, { method: 'POST' });
  check('abort reclaims the space', (await aborted.json()).removed === true);
}

/* 8 — anonymous quota */
console.log('\nanonymous quota');
{
  const jar = new Jar();
  const res = await jar.fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'enorme.bin',
      ttlHours: 1,
      files: [{ path: 'enorme.bin', size: 200 * 1024 * 1024, type: '' }],
    }),
  });
  const body = await res.json();
  check('over 100 MB is refused for anonymous visitors', res.status === 413 && body.needsAuth === true);
}

/* 9 — path traversal */
console.log('\npath safety');
{
  const jar = new Jar();
  const bytes = randomBytes(256);
  const { body } = await upload(
    jar,
    [{ path: '../../../../etc/passwd', bytes }, { path: 'C:\\Windows\\System32\\evil.dll', bytes }],
    { kind: 'folder', name: 'malicioso' },
  );
  const html = await (await jar.fetch(`/d/${body.slug}`)).text();
  const names = [...html.matchAll(/\/f\/[a-f0-9]+" download title="([^"]+)"/g)].map((m) => m[1]!);
  check('both files were stored', names.length === 2, JSON.stringify(names));
  check('traversal is stripped', names.every((n) => !n.includes('..')), JSON.stringify(names));
  check('drive letters are stripped', names.every((n) => !/^[a-zA-Z]:/.test(n)), JSON.stringify(names));
  check('the rest of each path survives', names.includes('etc/passwd') && names.includes('Windows/System32/evil.dll'),
    JSON.stringify(names));
}

/* 10 — the janitor really deletes */
console.log('\njanitor');
{
  const jar = new Jar();
  const { body } = await upload(jar, [{ path: 'caduca.bin', bytes: randomBytes(4096) }]);

  const client = new MongoClient(env.mongoUri);
  await client.connect();
  const col = client.db(env.mongoDb).collection('bundles');

  const before = await col.findOne({ slug: body.slug });
  check('the bundle is in mongo', !!before);

  // push it into the past and let the sweeper find it
  await col.updateOne({ slug: body.slug }, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
  check('an expired bundle 404s immediately', (await jar.fetch(`/dl/${body.slug}`)).status === 404);

  const { sweep } = await import('../src/lib/cleanup');
  const report = await sweep();
  check('the sweep removed it', report.expired >= 1, JSON.stringify(report));
  check('it is gone from mongo', (await col.countDocuments({ slug: body.slug })) === 0);

  await client.close();
}

/* things that once broke */
console.log('\nregressions');
{
  const bytes = randomBytes(64);
  const json = { 'content-type': 'application/json' };
  const jar = new Jar();

  const odd = await upload(jar, [{ path: '写真🎉.txt', bytes }]);
  const named = await jar.fetch(`/dl/${odd.body.slug}`);
  check('a name outside latin-1 downloads', named.status === 200
    && named.headers.get('content-disposition')!.includes("filename*=UTF-8''%E5%86%99"), String(named.status));
  await named.arrayBuffer();

  const last = await upload(jar, [{ path: 'uno.bin', bytes }], { maxDownloads: 1 });
  const rush = await Promise.all([1, 2, 3, 4, 5].map(async () => {
    const res = await jar.fetch(`/dl/${last.body.slug}`);
    await res.arrayBuffer();
    return res.status;
  }));
  check('only one of five simultaneous requests gets the last download', rush.filter((x) => x === 200).length === 1, rush.join());

  const svg = await upload(jar, [{ path: 'a.svg', bytes, type: 'image/svg+xml' }]);
  const svgFile = /\/f\/([0-9a-f]+)/.exec(await (await jar.fetch(`/d/${svg.body.slug}`)).text())?.[1];
  const id = svgFile ?? ((await (await jar.fetch('/api/resolve', { method: 'POST', headers: json, body: JSON.stringify({ code: svg.body.code }) })).json()) as any).bundle.files[0].id;
  const inline = await jar.fetch(`/dl/${svg.body.slug}/f/${id}?view`);
  check('an SVG never opens inside the site', inline.headers.get('content-disposition')!.startsWith('attachment'));
  await inline.arrayBuffer();

  const junk = await Promise.all(['/api/resolve', '/api/unlock', '/api/upload/init'].map(async (url) =>
    (await jar.fetch(url, { method: 'POST', headers: json, body: 'null' })).status));
  check('a nonsense body is refused, not a crash', junk.every((x) => x >= 400 && x < 500), junk.join());

  const page = await (await jar.fetch(`/d/${odd.body.slug}`)).text();
  // Astro's prefetcher ships as page.<hash>.js
  check('download links are never prefetched', !/_astro\/page\.[\w-]+\.js/.test(page));
}

/* teardown — leave the panel's database exactly as we found it */
console.log('\nteardown');
{
  const client = new MongoClient(env.mongoUri);
  await client.connect();
  const col = client.db(env.mongoDb).collection('bundles');
  await col.updateMany({ slug: { $in: created } }, { $set: { expiresAt: new Date(0) } });

  const { sweep } = await import('../src/lib/cleanup');
  await sweep();
  await sweep();

  const left = await col.countDocuments({ slug: { $in: created } });
  check('every test bundle was cleaned up', left === 0, `${left} left of ${created.length}`);

  const sessions = client.db(env.mongoDb).collection('upload_sessions');
  await sessions.deleteMany({ uploadId: { $in: uploads } });
  await client.close();
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
