/**
 * Prepares the MongoDB database KLoad expects: collections and indexes.
 * Safe to run as many times as you like.
 *
 *   bun run db:setup
 */
import { MongoClient } from 'mongodb';
import { env } from '../src/lib/env';
import { ensureIndexes } from '../src/lib/db';

const redacted = env.mongoUri.replace(/\/\/([^:]+):([^@]+)@/, '//$1:****@');
console.log(`→ connecting to ${redacted}`);

if (/USER:PASSWORD@HOST:PORT/.test(env.mongoUri)) {
  console.error('\n✗ MONGODB_URI is still the placeholder. Edit .env first.\n');
  process.exit(1);
}

const client = new MongoClient(env.mongoUri, { serverSelectionTimeoutMS: 10_000 });

try {
  await client.connect();
  const db = client.db(env.mongoDb);
  await db.command({ ping: 1 });
  console.log(`✓ connected — database "${env.mongoDb}"`);

  await ensureIndexes(db);
  console.log('✓ indexes created');

  for (const name of ['bundles', 'upload_sessions']) {
    const indexes = await db.collection(name).indexes();
    console.log(`  ${name}: ${indexes.map((index) => index.name).join(', ')}`);
  }
  console.log('\nReady.');
} catch (err) {
  console.error('\n✗ setup failed:', (err as Error).message, '\n');
  process.exitCode = 1;
} finally {
  await client.close();
}
