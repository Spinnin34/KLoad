/**
 * Builds KLoad and packs everything the Pterodactyl server needs into
 * `release/kload-deploy.zip`.
 *
 *   bun run pack
 *
 * The archive holds the compiled app, the manifests needed to install the two
 * runtime dependencies, and a start script — no source, no node_modules.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';

const root = process.cwd();
const outDir = path.join(root, 'release');
const outFile = path.join(outDir, 'kload-deploy.zip');

console.log('→ building…');
const build = spawnSync('bun', ['run', 'build'], { stdio: 'inherit', shell: true });
if (build.status !== 0) {
  console.error('✗ build failed');
  process.exit(1);
}

await fsp.mkdir(outDir, { recursive: true });
await fsp.rm(outFile, { force: true });

const startScript = `#!/bin/sh
# KLoad — Pterodactyl start script
set -e
[ -d node_modules ] || bun install --production --frozen-lockfile
exec bun ./dist/server/entry.mjs
`;

const archive = archiver('zip', { zlib: { level: 9 } });
const sink = fs.createWriteStream(outFile);
archive.pipe(sink);

archive.directory(path.join(root, 'dist'), 'dist');
for (const file of ['package.json', 'bun.lock', '.env.example']) {
  const abs = path.join(root, file);
  if (fs.existsSync(abs)) archive.file(abs, { name: file });
}
archive.append(startScript, { name: 'start.sh', mode: 0o755 });
archive.directory(path.join(root, 'pterodactyl'), 'pterodactyl');

await archive.finalize();
await new Promise((resolve) => sink.on('close', resolve));

const { size } = await fsp.stat(outFile);
console.log(`\n✓ ${path.relative(root, outFile)} — ${(size / 1048576).toFixed(1)} MB`);
console.log('  Upload it to the panel, unzip it in /home/container, and start the server.\n');
