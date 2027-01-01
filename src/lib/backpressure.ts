import type { ServerResponse } from 'node:http';
import { NodeApp } from 'astro/app/node';

/**
 * Astro writes a response as fast as it can be read, without waiting for the
 * visitor to receive it. From disk that means a slow download is held in memory
 * whole. Here each read waits until what was already written has gone out.
 */
function paced(body: ReadableStream<Uint8Array>, destination: ServerResponse): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (destination.writableNeedDrain) await drained(destination);
      if (destination.destroyed) return; // Astro cancels the stream on close
      const { done, value } = await reader.read();
      if (destination.destroyed) return;
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  }, { highWaterMark: 0 });
}

function drained(destination: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      destination.off('drain', done);
      destination.off('close', done);
      resolve();
    };
    destination.on('drain', done);
    destination.on('close', done);
  });
}

const write = NodeApp.writeResponse;
NodeApp.writeResponse = (source, destination) =>
  write(source.body ? new Response(paced(source.body, destination), source) : source, destination);
