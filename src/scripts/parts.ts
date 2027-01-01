/**
 * Downloads a file over several connections at once: a single one through the
 * tunnel carries only a fraction of what the line can take.
 */
const PARTS = 8;
const SMALLEST_PART = 4e6;
const ATTEMPTS = 4;

/** The server said no; asking again would get the same answer. */
class Refused extends Error {}

const CUT = 'La descarga se ha cortado. Inténtalo otra vez.';
const GONE = 'El archivo ya no está disponible.';

interface Options {
  size: number;
  /** False for a zip, which is built on the fly and cannot be split. */
  split: boolean;
  signal: AbortSignal;
  onProgress: (got: number) => void;
  /** Where to go on if `url` cannot be reached. */
  fallback?: string;
}

/** Reads a body into blobs, which the browser can move out of memory. */
async function collect(body: ReadableStream<Uint8Array>, into: Blob[], onBytes: (n: number) => void): Promise<void> {
  const reader = body.getReader();
  let batch: BlobPart[] = [];
  let held = 0;
  const flush = () => {
    if (held) into.push(new Blob(batch));
    batch = [];
    held = 0;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      batch.push(value as Uint8Array<ArrayBuffer>);
      held += value.length;
      onBytes(value.length);
      if (held > 8e6) flush();
    }
  } finally {
    flush(); // what did arrive is kept, so a retry only asks for the rest
  }
}

export async function download(url: string, { size, split, signal, onProgress, fallback }: Options): Promise<Blob> {
  const stop = new AbortController();
  const abort = () => stop.abort(signal.reason);
  if (signal.aborted) abort();
  signal.addEventListener('abort', abort);

  let got = 0;
  const count = (bytes: number) => onProgress((got += bytes));
  const request = async (range?: string) => {
    const ask = (from: string) => fetch(from, { signal: stop.signal, headers: range ? { range } : {} });
    const res = await ask(url).catch((error) => {
      if (!fallback || stop.signal.aborted) throw error;
      url = fallback;
      return ask(url);
    });
    if (res.status === 429) throw new Refused('Demasiadas descargas seguidas. Espera un minuto.');
    // a gate or an error page is not the file
    if (!res.ok || !res.body || res.redirected) throw new Refused(GONE);
    return res as Response & { body: ReadableStream<Uint8Array> };
  };

  /** Bytes `start` to `end`, both included, picking up where a cut left off. */
  const part = async (start: number, end: number, res?: Awaited<ReturnType<typeof request>>): Promise<Blob[]> => {
    const blobs: Blob[] = [];
    let at = start;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res ??= await request(`bytes=${at}-${end}`);
        if (res.status !== 206) throw new Refused(GONE);
        await collect(res.body, blobs, (bytes) => {
          at += bytes;
          count(bytes);
        });
        if (at === end + 1) return blobs;
        throw new Error(CUT);
      } catch (error) {
        if (stop.signal.aborted || error instanceof Refused || attempt === ATTEMPTS) throw error;
        res = undefined;
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        stop.signal.throwIfAborted();
      }
    }
  };

  try {
    const parts = split ? Math.min(PARTS, Math.floor(size / SMALLEST_PART)) : 1;
    const step = Math.ceil(size / parts);
    const first = await request(parts > 1 ? `bytes=0-${step - 1}` : undefined);
    const type = first.headers.get('content-type') ?? '';

    // links with a download limit are always served whole
    if (first.status !== 206) {
      const blobs: Blob[] = [];
      await collect(first.body, blobs, count);
      // a zip is a little larger than its contents, so only "too short" is a failure
      if (got < size) throw new Error(CUT);
      return new Blob(blobs, { type });
    }

    // all of them start now: one asked for later could find the link expired
    const blobs = await Promise.all(Array.from({ length: parts }, (_, i) =>
      part(i * step, Math.min(size, (i + 1) * step) - 1, i ? undefined : first)));
    return new Blob(blobs.flat(), { type });
  } catch (error) {
    stop.abort(); // one lost part is a lost file
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
