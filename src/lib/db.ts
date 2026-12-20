import { MongoClient, type Collection, type Db } from 'mongodb';
import { env } from './env';
import type { Bundle, UploadSession } from './models';

let clientPromise: Promise<MongoClient> | null = null;
let indexesReady = false;

function connect(): Promise<MongoClient> {
  if (!clientPromise) {
    const client = new MongoClient(env.mongoUri, {
      maxPoolSize: 25,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 8000,
      retryWrites: true,
      // No wire compression on purpose: these documents are a few hundred
      // bytes of metadata, and zstd/snappy would drag in native modules that
      // a Pterodactyl container may not have.
    });
    clientPromise = client.connect().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

export async function getDb(): Promise<Db> {
  const client = await connect();
  const db = client.db(env.mongoDb);
  if (!indexesReady) {
    indexesReady = true;
    await ensureIndexes(db).catch((err) => {
      indexesReady = false;
      console.error('[kload] index setup failed:', err);
    });
  }
  return db;
}

export async function bundles(): Promise<Collection<Bundle>> {
  return (await getDb()).collection<Bundle>('bundles');
}

export async function uploadSessions(): Promise<Collection<UploadSession>> {
  return (await getDb()).collection<UploadSession>('upload_sessions');
}

export async function ensureIndexes(db: Db): Promise<void> {
  const b = db.collection<Bundle>('bundles');
  await b.createIndexes([
    { key: { slug: 1 }, name: 'slug_unique', unique: true },
    { key: { code: 1 }, name: 'code_unique', unique: true },
    { key: { expiresAt: 1 }, name: 'expiry_sweep' },
    { key: { ownerId: 1, createdAt: -1 }, name: 'owner_recent' },
    { key: { ipHash: 1, createdAt: -1 }, name: 'ip_recent' },
  ]);

  const u = db.collection<UploadSession>('upload_sessions');
  await u.createIndexes([
    { key: { uploadId: 1 }, name: 'upload_unique', unique: true },
    { key: { staleAt: 1 }, name: 'stale_sweep' },
    { key: { ownerId: 1 }, name: 'owner' },
  ]);
}

export async function closeDb(): Promise<void> {
  if (!clientPromise) return;
  const client = await clientPromise;
  clientPromise = null;
  indexesReady = false;
  await client.close();
}
