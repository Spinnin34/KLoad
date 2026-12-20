/**
 * The upload engine, with no idea what the page looks like.
 *
 * Files are cut into chunks and PUT at explicit byte offsets, four at a time,
 * so nothing is ever held in memory whole.
 */
export interface Item { file: File; path: string }

export interface Published {
  slug: string;
  code: string;
  manage: string;
  expiresAt: string;
  name: string;
  requireCode: boolean;
}

const PARALLEL = 4;
const ATTEMPTS = 4;

/* ── reading a drop, folders included ── */

async function walk(entry: FileSystemEntry, prefix: string, out: Item[], cap: number): Promise<void> {
  if (out.length >= cap) return;
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) =>
      (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
    );
    if (file) out.push({ file, path });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    );
    if (!batch.length) return;
    for (const child of batch) await walk(child, path, out, cap);
  }
}

export async function readDrop(transfer: DataTransfer, cap: number): Promise<Item[]> {
  // entries and files must both be taken before the first await
  const entries = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter((e) => !!e);
  const files = [...transfer.files];
  const out: Item[] = [];
  for (const entry of entries) await walk(entry, '', out, cap);
  return out.length ? out : files.map((file) => ({ file, path: file.name }));
}

/* ── sending ── */

export class Transfer {
  private live = new Set<XMLHttpRequest>();
  private stopped = false;
  private id = '';

  constructor(
    private items: Item[],
    private options: Record<string, unknown>,
    private onProgress: (sent: number) => void,
  ) {}

  async run(): Promise<Published> {
    const init = await this.post('/api/upload/init', {
      ...this.options,
      files: this.items.map(({ file, path }) => ({ path, name: file.name, size: file.size, type: file.type })),
    });
    this.id = init.uploadId;
    if (this.stopped) {
      this.cancel();
      throw new DOMException('cancelled', 'AbortError');
    }

    const tasks: Array<{ file: File; id: string; start: number; end: number }> = [];
    (init.files as Array<{ id: string; chunk: number }>).forEach(({ id, chunk }, index) => {
      const { file } = this.items[index]!;
      for (let start = 0; start < file.size; start += chunk) {
        tasks.push({ file, id, start, end: Math.min(file.size, start + chunk) });
      }
    });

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
        for (let attempt = 1; ; attempt += 1) {
          try {
            await this.put(task, (bytes) => report(index, bytes));
            report(index, task.end - task.start);
            break;
          } catch (error) {
            report(index, 0);
            if (this.stopped || attempt === ATTEMPTS) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (this.stopped) throw new DOMException('cancelled', 'AbortError');
      return await this.post(`/api/upload/finish?u=${this.id}`);
    } catch (error) {
      const asked = this.stopped; // an aborted request also looks like a lost one
      this.cancel();
      throw asked ? new DOMException('cancelled', 'AbortError') : error;
    }
  }

  cancel(): void {
    this.stopped = true;
    for (const xhr of this.live) xhr.abort();
    if (this.id) void fetch(`/api/upload/abort?u=${this.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
    this.id = '';
  }

  private async post(url: string, body?: unknown): Promise<any> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw new Error(data?.error ?? 'El servidor no responde. Inténtalo otra vez.');
    return data;
  }

  private put(task: { file: File; id: string; start: number; end: number }, progress: (n: number) => void) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); // fetch cannot report upload progress
      this.live.add(xhr);
      xhr.open('PUT', `/api/upload/chunk?u=${this.id}&f=${task.id}&o=${task.start}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.responseType = 'json';
      xhr.upload.onprogress = (event) => progress(event.loaded);
      xhr.onloadend = () => {
        this.live.delete(xhr);
        if (xhr.status === 200 && xhr.response?.ok) return resolve();
        const message = xhr.status
          ? `El servidor rechazó el fragmento (HTTP ${xhr.status}). Inténtalo otra vez.`
          : 'Se ha cortado la subida. Comprueba tu conexión e inténtalo otra vez.';
        reject(new Error(xhr.response?.error || message));
      };
      xhr.send(task.file.slice(task.start, task.end));
    });
  }
}
