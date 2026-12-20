import type { ObjectId } from 'mongodb';

export interface BundleFile {
  /** stable id inside the bundle */
  id: string;
  /** path relative to the bundle root, e.g. "assets/img/logo.png" */
  path: string;
  /** basename */
  name: string;
  size: number;
  type: string;
  /** blob location relative to STORAGE_DIR */
  blob: string;
}

export interface Bundle {
  _id?: ObjectId;
  /** public url id */
  slug: string;
  /** 6-letter human code */
  code: string;
  kind: 'file' | 'folder';
  name: string;
  files: BundleFile[];
  fileCount: number;
  totalSize: number;

  hasPassword: boolean;
  passwordHash?: string;
  passwordSalt?: string;
  /** when true the slug alone is not enough — the code must be supplied */
  requireCode: boolean;

  createdAt: Date;
  expiresAt: Date;
  ttlHours: number;

  downloads: number;
  maxDownloads: number | null;

  ownerId: string | null;
  ownerName: string | null;
  /** truncated hash of the uploader ip, for abuse throttling only */
  ipHash: string | null;

  /** storage sub-directory relative to STORAGE_DIR */
  dir: string;
}

export interface PendingFile {
  id: string;
  path: string;
  name: string;
  size: number;
  type: string;
  blob: string;
  /** chunk size chosen for this file, in bytes */
  chunk: number;
  /** indexes of the chunks already written to disk */
  parts: number[];
}

export interface UploadSession {
  _id?: ObjectId;
  uploadId: string;
  dir: string;
  kind: 'file' | 'folder';
  name: string;
  files: PendingFile[];
  totalSize: number;
  ttlHours: number;
  hasPassword: boolean;
  passwordHash?: string;
  passwordSalt?: string;
  requireCode: boolean;
  maxDownloads: number | null;
  ownerId: string | null;
  ownerName: string | null;
  ipHash: string | null;
  createdAt: Date;
  /** abandoned-upload cutoff */
  staleAt: Date;
  finished: boolean;
  /** set while one request is turning the upload into a bundle */
  publishing?: boolean;
  /** the answer already given, repeated if the browser missed it */
  receipt?: Record<string, unknown>;
}

export interface SessionUser {
  sub: string;
  name: string;
  email?: string;
  picture?: string;
}
