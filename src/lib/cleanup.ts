/**
 * The janitor.
 *
 * KLoad is deliberately ephemeral, so reclaiming space is a first-class
 * feature rather than an afterthought. Three sweeps run on an interval:
 *
 *  1. expired bundles        — past their 1–24 h window, or out of downloads
 *  2. abandoned uploads      — started but never finished
 *  3. stray directories      — blobs on disk with no record in Mongo
 *
 * plus an optional disk budget that evicts the soonest-to-expire bundles
 * when the storage directory grows past its allowance.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { bundles, uploadSessions } from './db';
import { env } from './env';
import { blobPath, dirSize, ensureDirs, isBusy, removeDir, tempPath } from './storage';

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export interface SweepReport {
  expired: number;
  abandoned: number;
  strays: number;
  evicted: number;
  bytesFreed: number;
  ms: number;
}

export async function sweep(): Promise<SweepReport> {
  const started = Date.now();
  const report: SweepReport = { expired: 0, abandoned: 0, strays: 0, evicted: 0, bytesFreed: 0, ms: 0 };
  const now = new Date();

  const col = await bundles();

  /* 1 ── expired, or download-limit reached */
  const dead = await col
    .find(
      {
        $or: [
          { expiresAt: { $lte: now } },
          { $expr: { $and: [{ $ne: ['$maxDownloads', null] }, { $gte: ['$downloads', '$maxDownloads'] }] } },
        ],
      },
      { projection: { _id: 1, dir: 1, totalSize: 1 } },
    )
    .limit(500)
    .toArray();

  for (const bundle of dead) {
    if (isBusy(bundle.dir)) continue; // already unreachable; erased once it has been sent
    await removeDir(blobPath(bundle.dir));
    await col.deleteOne({ _id: bundle._id });
    report.expired += 1;
    report.bytesFreed += bundle.totalSize ?? 0;
  }

  /* 2 ── abandoned upload sessions */
  const sessions = await uploadSessions();
  const stale = await sessions
    .find({ finished: false, staleAt: { $lte: now } }, { projection: { _id: 1, dir: 1 } })
    .limit(500)
    .toArray();

  for (const session of stale) {
    await removeDir(tempPath(session.dir));
    await sessions.deleteOne({ _id: session._id });
    report.abandoned += 1;
  }
  // finished sessions are only a receipt, kept for an hour in case it is asked for again
  await sessions.deleteMany({
    finished: true,
    staleAt: { $lte: now },
  });

  /* 3 ── stray blob directories with no bundle behind them */
  report.strays = await sweepStrays(now);

  /* 4 ── disk budget */
  if (env.diskBudgetBytes > 0) {
    const evicted = await enforceBudget();
    report.evicted = evicted.count;
    report.bytesFreed += evicted.bytes;
  }

  report.ms = Date.now() - started;
  return report;
}

async function sweepStrays(now: Date): Promise<number> {
  let removed = 0;
  const col = await bundles();

  for (const [root, resolve] of [
    [env.storageDir, blobPath],
    [env.tempDir, tempPath],
  ] as const) {
    let entries: string[];
    try {
      entries = await fsp.readdir(root);
    } catch {
      continue;
    }

    for (const name of entries) {
      const abs = path.join(root, name);
      const stat = await fsp.stat(abs).catch(() => null);
      if (!stat?.isDirectory()) continue;
      // give in-flight uploads a wide berth
      if (now.getTime() - stat.mtimeMs < env.orphanTtlMinutes * 60 * 1000) continue;

      const known =
        root === env.storageDir
          ? await col.countDocuments({ dir: name }, { limit: 1 })
          : await (await uploadSessions()).countDocuments({ dir: name }, { limit: 1 });

      if (!known) {
        await removeDir(resolve(name));
        removed += 1;
      }
    }
  }
  return removed;
}

async function enforceBudget(): Promise<{ count: number; bytes: number }> {
  const used = await dirSize(env.storageDir);
  if (used <= env.diskBudgetBytes) return { count: 0, bytes: 0 };

  let over = used - env.diskBudgetBytes;
  const col = await bundles();
  const victims = await col
    .find({}, { projection: { _id: 1, dir: 1, totalSize: 1 }, sort: { expiresAt: 1 } })
    .limit(200)
    .toArray();

  let count = 0;
  let bytes = 0;
  for (const victim of victims) {
    if (over <= 0) break;
    await removeDir(blobPath(victim.dir));
    await col.deleteOne({ _id: victim._id });
    const size = victim.totalSize ?? 0;
    over -= size;
    bytes += size;
    count += 1;
  }
  console.warn(`[kload] disk budget exceeded — evicted ${count} bundle(s), ${bytes} bytes`);
  return { count, bytes };
}

export async function stats() {
  const col = await bundles();
  const now = new Date();
  const [agg] = await col
    .aggregate<{ count: number; bytes: number; files: number }>([
      { $match: { expiresAt: { $gt: now } } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          bytes: { $sum: '$totalSize' },
          files: { $sum: '$fileCount' },
        },
      },
    ])
    .toArray();

  return {
    bundles: agg?.count ?? 0,
    files: agg?.files ?? 0,
    bytes: agg?.bytes ?? 0,
  };
}

export function startJanitor(): void {
  if (timer) return;
  const interval = Math.max(10, env.cleanupIntervalSeconds) * 1000;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const report = await sweep();
      if (report.expired || report.abandoned || report.strays || report.evicted) {
        console.log(
          `[kload] janitor: ${report.expired} expired, ${report.abandoned} abandoned, ` +
            `${report.strays} stray, ${report.evicted} evicted (${report.ms} ms)`,
        );
      }
    } catch (err) {
      console.error('[kload] janitor failed:', err);
    } finally {
      running = false;
    }
  };

  timer = setInterval(tick, interval);
  timer.unref?.();
  void ensureDirs().then(() => setTimeout(tick, 2500));
  console.log(`[kload] janitor armed — every ${interval / 1000}s`);
}

export function stopJanitor(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
