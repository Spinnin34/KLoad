/**
 * The upload engine, with no idea what the page looks like.
 *
 * Files are cut into chunks and PUT at explicit byte offsets, several at a time,
 * so nothing is ever held in memory whole.
 */
import { reach } from './route';

export interface Item { file: File; path: string }

export interface Published {
  slug: string;
  code: string;
  manage: string;
  expiresAt: string;
  ttlHours: number;
  name: string;
  requireCode: boolean;
}

/* Small files spend their time waiting for answers, not sending, so many go at
   once. Full chunks fill the line with a few, and more would only mean losing
   more when the connection drops. */
const MOST_PARALLEL = 16;
const LEAST_PARALLEL = 6;
const IN_FLIGHT = 48 * 1024 * 1024;
const parallelFor = (bytes: number, tasks: number) =>
  Math.max(LEAST_PARALLEL, Math.min(MOST_PARALLEL, Math.floor((IN_FLIGHT * tasks) / Math.max(1, bytes))));

// about a minute in all: long enough to ride out a server restart
const ATTEMPTS = 7;
const PAUSES = [1000, 2000, 4000, 8000, 15_000, 30_000];

const OFFLINE = 'Se ha cortado la conexión con el servidor. Inténtalo otra vez.';

class Refused extends Error {
  /** A 4xx will be refused again however often it is repeated. */
  final: boolean;
  constructor(message: string, status: number) {
    super(message);
    this.final = status >= 400 && status < 500 && status !== 408 && status !== 429;
  }
}

const cancelled = () => new DOMException('cancelled', 'AbortError');

/* ── reading a drop, folders included ── */

/** What a drop held, and the paths the browser was not able to read. */
export interface Dropped { items: Item[]; unread: string[] }

async function walk(entry: FileSystemEntry, prefix: string, { items, unread }: Dropped, cap: number): Promise<void> {
  if (items.length >= cap) return;
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) =>
      (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
    );
    if (file) items.push({ file, path });
    else unread.push(path);
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => {
        unread.push(`${path}/`);
        resolve([]);
      }),
    );
    if (!batch.length) return;
    for (const child of batch) await walk(child, path, { items, unread }, cap);
  }
}

export async function readDrop(transfer: DataTransfer, cap: number): Promise<Dropped> {
  // entries and files must both be taken before the first await
  const entries = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter((e) => !!e);
  const files = [...transfer.files];
  const out: Dropped = { items: [], unread: [] };
  for (const entry of entries) await walk(entry, '', out, cap);
  // a dropped folder also shows up in `files`, as something that cannot be read
  return entries.length ? out : { items: files.map((file) => ({ file, path: file.name })), unread: [] };
}

/* ── sending ── */

export class Transfer {
  private live = new Set<XMLHttpRequest>();
  private stopped = false;
  private wake = new Set<() => void>();
  private id = '';
  private base = ''; // where chunks go: the direct address, or '' for this one

  constructor(
    private items: Item[],
    private options: Record<string, unknown>,
    private onProgress: (sent: number) => void,
    private direct = '',
  ) {}

  async run(): Promise<Published> {
    const route = reach(this.direct);
    const init = await this.post('/api/upload/init', {
      ...this.options,
      files: this.items.map(({ file, path }) => ({ path, name: file.name, size: file.size, type: file.type })),
    });
    this.id = init.uploadId;
    this.base = await route;
    if (this.stopped) {
      this.cancel();
      throw cancelled();
    }

    const tasks: Array<{ file: File; id: string; start: number; end: number }> = [];
    (init.files as Array<{ id: string; chunk: number }>).forEach(({ id, chunk }, index) => {
      const { file } = this.items[index]!;
      for (let start = 0; start < file.size; start += chunk) {
        tasks.push({ file, id, start, end: Math.min(file.size, start + chunk) });
      }
    });

    const bytes = this.items.reduce((sum, { file }) => sum + file.size, 0);

    // bytes are tracked per chunk, so a retried chunk never counts twice
    const sent = new Map<number, number>();
    let total = 0;
    const report = (task: number, bytes: number) => {
      total += bytes - (sent.get(task) ?? 0);
      sent.set(task, bytes);
      this.onProgress(total);
    };

    let next = 0;
    const worker = async () => {
      while (next < tasks.length && !this.stopped) {
        const index = next++;
        const task = tasks[index]!;
        await this.retry(async () => {
          try {
            await this.put(task, (bytes) => report(index, bytes));
            report(index, task.end - task.start);
          } catch (error) {
            report(index, 0);
            throw error;
          }
        });
      }
    };

    try {
      await Promise.all(Array.from({ length: parallelFor(bytes, tasks.length) }, worker));
      if (this.stopped) throw cancelled();
      const published: Published = await this.retry(() => this.post(`/api/upload/finish?u=${this.id}`));
      if (this.stopped) {
        // cancelled a moment too late: take it down again
        void fetch(`/api/bundle/${published.slug}`, {
          method: 'DELETE', keepalive: true,
          headers: { 'content-type': 'application/json', 'x-kload-manage': published.manage }, body: '{}',
        }).catch(() => {});
        throw cancelled();
      }
      return published;
    } catch (error) {
      const asked = this.stopped; // an aborted request also looks like a lost one
      this.cancel();
      throw asked ? cancelled() : error;
    }
  }

  cancel(): void {
    this.stopped = true;
    for (const wake of this.wake) wake();
    for (const xhr of this.live) xhr.abort();
    if (this.id) void fetch(`/api/upload/abort?u=${this.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
    this.id = '';
  }

  private async retry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await run();
      } catch (error) {
        if (this.stopped || attempt === ATTEMPTS || (error instanceof Refused && error.final)) throw error;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            this.wake.delete(done);
            resolve();
          };
          const timer = setTimeout(done, PAUSES[attempt - 1]);
          this.wake.add(done); // cancelling does not wait for the pause to end
        });
        if (this.stopped) throw cancelled();
      }
    }
  }

  private async post(url: string, body?: unknown): Promise<any> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }).catch(() => {
      throw new Error(OFFLINE);
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw new Refused(data?.error ?? 'El servidor no responde. Inténtalo otra vez.', res.status);
    return data;
  }

  private put(task: { file: File; id: string; start: number; end: number }, progress: (n: number) => void) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); // fetch cannot report upload progress
      this.live.add(xhr);
      const { base } = this;
      xhr.open('PUT', `${base}/api/upload/chunk`);
      xhr.setRequestHeader('x-kload-upload', this.id);
      xhr.setRequestHeader('x-kload-file', task.id);
      xhr.setRequestHeader('x-kload-offset', String(task.start));
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.responseType = 'json';
      xhr.upload.onprogress = (event) => progress(event.loaded);
      xhr.onloadend = () => {
        this.live.delete(xhr);
        if (xhr.status === 200 && xhr.response?.ok) return resolve();
        // the direct address stopped answering: the next try goes the usual way
        if (!xhr.status && base) this.base = '';
        const message = xhr.status
          ? `El servidor rechazó el fragmento (HTTP ${xhr.status}). Inténtalo otra vez.`
          : OFFLINE;
        reject(new Refused(xhr.response?.error || message, xhr.status));
      };
      xhr.send(task.file.slice(task.start, task.end));
    });
  }
}
