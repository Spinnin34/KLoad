import * as progress from './progress';
import { drawQr } from './qr';
import { ceiling, scene } from './scene';
import { formatEta, formatRate } from '~/lib/format';
import { copy, reduced, say, shake } from './ui';

let abort: AbortController | null = null;

/* the clock runs live: the water climbs it, and a drop lands on every second */
const time = document.querySelector<HTMLElement>('.time')!;
/** It starts at the feet of the digits and ends just under their tops. */
const water = (gone: number) => {
  if (abort) return;
  const { bottom, height } = time.getBoundingClientRect();
  scene.rest(ceiling(), (innerHeight - bottom + 6 + gone * (height * 0.86 - 6)) / innerHeight);
};

if (time.dataset.left) {
  // counted from what the server says is left: the visitor's clock may be wrong
  const until = Date.now() + Number(time.dataset.left);
  const total = Number(time.dataset.ttl) * 3_600_000;
  const cells = [...time.querySelectorAll('i')];
  const gone = () => Math.max(0, Math.min(1, 1 - (until - Date.now()) / total));
  const tick = () => {
    const ms = until - Date.now();
    if (ms <= 0) {
      // a download that started in time is allowed to finish
      setTimeout(abort ? tick : () => location.reload(), 1200);
      return;
    }
    const left = Math.floor(ms / 1000);
    const text = [left / 3600, (left / 60) % 60, left % 60]
      .map((n) => String(Math.floor(n)).padStart(2, '0'))
      .join(':');
    cells.forEach((cell, i) => {
      const digit = cell.firstElementChild as HTMLElement;
      if (digit.textContent === text[i]) return;
      digit.dataset.old = digit.textContent!;
      digit.textContent = text[i]!;
      if (!reduced()) {
        digit.animate({ transform: ['translateY(-100%)', 'none'] }, { duration: 420, easing: 'cubic-bezier(0.16,1,0.3,1)' });
      }
    });
    if (left % 10 === 0) water(gone());
    setTimeout(tick, (ms % 1000) + 5);
  };
  water(gone());
  addEventListener('resize', () => water(gone()));
  scene.drip({
    x: () => {
      const box = cells.at(-1)!.getBoundingClientRect();
      return box.left + box.width / 2;
    },
    phase: () => 1 - ((((until - Date.now()) % 1000) + 1000) % 1000) / 1000,
    fall: 0.5,
  });
  tick();
} else {
  water(1);
  addEventListener('resize', () => water(1));
}

const here = location.origin + location.pathname;
const qr = document.querySelector<HTMLElement>('[data-qr]');
if (qr) drawQr(qr, here);
const copier = document.querySelector<HTMLElement>('[data-copy]');
copier?.addEventListener('click', () => copy(here, copier));

const form = document.querySelector<HTMLFormElement>('[data-unlock]');
if (form) {
  const button = form.querySelector('button')!;
  form.querySelector('input')?.focus();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      const res = await fetch('/api/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: form.dataset.unlock, ...Object.fromEntries(new FormData(form)) }),
      });
      const data = await res.json();
      if (data.ok) return location.reload();
      say(data.error);
      shake(form);
    } catch {
      say('El servidor no responde. Inténtalo otra vez.');
    }
    button.disabled = false;
  });
}

/* ── downloading ── */

const get = document.querySelector<HTMLAnchorElement>('[data-get]');
const page = document.querySelector<HTMLElement>('[data-page]')!;
progress.onCancel(() => abort?.abort());

/**
 * Reading the response ourselves is what makes a true percentage possible, but
 * it means holding the file until it is complete. Past this size the browser's
 * own download manager is the better tool, so the link is left alone.
 */
const limit = matchMedia('(pointer: coarse)').matches ? 300e6 : 1.5e9;

get?.addEventListener('click', async (event) => {
  const size = Number(get.dataset.size);
  if (size > limit || !window.ReadableStream) return;
  event.preventDefault();
  if (abort) return;
  abort = new AbortController();

  page.inert = true;
  progress.begin('top', get.dataset.name!);
  try {
    const res = await fetch(get.href, { signal: abort.signal });
    if (res.status === 429) throw new Error('Demasiadas descargas seguidas. Espera un minuto.');
    // a gate or an error page is not the file
    if (!res.ok || !res.body || res.redirected) throw new Error('El archivo ya no está disponible.');

    const started = performance.now();
    const reader = res.body.getReader();
    const done: Blob[] = [];
    let batch: BlobPart[] = [];
    let held = 0;
    let got = 0;
    let painted = 0;
    for (;;) {
      const { done: over, value } = await reader.read();
      if (over) break;
      batch.push(value);
      held += value.length;
      got += value.length;
      if (held > 32e6) {
        done.push(new Blob(batch)); // lets the browser move it out of memory
        batch = [];
        held = 0;
      }
      progress.update(size ? got / size : 1);
      const now = performance.now();
      if (now - painted > 250) {
        painted = now;
        const speed = got / ((now - started) / 1000);
        progress.note(`${formatRate(speed)}, quedan ${formatEta(Math.max(0, size - got) / speed)}`);
      }
    }
    // a zip is a little larger than its contents, so only "too short" is a failure
    if (got < size) throw new Error('La descarga se ha cortado. Inténtalo otra vez.');

    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([...done, ...batch], { type: res.headers.get('content-type') ?? '' }));
    link.download = 'zip' in get.dataset ? `${get.dataset.name!.replace(/\.zip$/i, '')}.zip` : get.dataset.name!;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);

    progress.note('Guardado en tus descargas');
    await progress.complete();
    get.textContent = 'Descargar otra vez';
  } catch (error) {
    progress.end();
    if ((error as Error).name !== 'AbortError') {
      say((error as Error).message === 'Failed to fetch' ? 'Se ha perdido la conexión. Inténtalo otra vez.' : (error as Error).message);
    }
  }
  scene.fill(0);
  page.inert = false;
  abort = null;
});
