/**
 * What KLoad is currently holding.
 *
 *   bun run db:stats
 */
import { MongoClient } from 'mongodb';
import { env } from '../src/lib/env';
import { formatBytes, formatDuration } from '../src/lib/format';
import type { Bundle } from '../src/lib/models';

const client = new MongoClient(env.mongoUri, { serverSelectionTimeoutMS: 10_000 });

try {
  await client.connect();
  const db = client.db(env.mongoDb);
  const col = db.collection<Bundle>('bundles');
  const now = new Date();

  const live = await col.countDocuments({ expiresAt: { $gt: now } });
  const expired = await col.countDocuments({ expiresAt: { $lte: now } });
  const sessions = await db.collection('upload_sessions').countDocuments({ finished: false });

  const [totals] = await col
    .aggregate<{ bytes: number; files: number; downloads: number }>([
      { $match: { expiresAt: { $gt: now } } },
      {
        $group: {
          _id: null,
          bytes: { $sum: '$totalSize' },
          files: { $sum: '$fileCount' },
          downloads: { $sum: '$downloads' },
        },
      },
    ])
    .toArray();

  console.log(`\n  KLoad · ${env.mongoDb}\n  ${'─'.repeat(44)}`);
  console.log(`  live bundles       ${live}`);
  console.log(`  awaiting cleanup   ${expired}`);
  console.log(`  uploads in flight  ${sessions}`);
  console.log(`  files stored       ${totals?.files ?? 0}`);
  console.log(`  bytes stored       ${formatBytes(totals?.bytes ?? 0)}`);
  console.log(`  downloads served   ${totals?.downloads ?? 0}`);

  const next = await col.find({ expiresAt: { $gt: now } }, { sort: { expiresAt: 1 }, limit: 5 }).toArray();
  if (next.length) {
    console.log(`\n  next to expire`);
    for (const bundle of next) {
      const left = formatDuration(bundle.expiresAt.getTime() - now.getTime());
      console.log(`    ${bundle.code}  ${left.padEnd(8)}  ${formatBytes(bundle.totalSize).padStart(9)}  ${bundle.name}`);
    }
  }
  console.log('');
} catch (err) {
  console.error('\n✗ could not read stats:', (err as Error).message, '\n');
  process.exitCode = 1;
} finally {
  await client.close();
}
