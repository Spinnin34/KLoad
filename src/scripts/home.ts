import { formatBytes, formatDuration, formatEta, formatRate, nameParts } from '~/lib/format';
import { Transfer, readDrop, type Item, type Published } from './transfer';
import { dialOf } from './dial';
import * as progress from './progress';
import { drawQr } from './qr';
import { scene } from './scene';
import { copy, reduced, say, shake } from './ui';

type State = 'idle' | 'set' | 'send' | 'done';

const app = document.querySelector<HTMLElement>('.app')!;
const el = <T extends HTMLElement = HTMLElement>(name: string) => app.querySelector<T>(`[data-el="${name}"]`)!;
const cfg = JSON.parse(app.dataset.config!) as {
  cap: number; capText: string; maxFiles: number; min: number; max: number; hours: number; login: string; direct: string;
};

const dial = app.querySelector<HTMLElement>('[data-dial]')!;
const disc = dialOf(dial);
const range = el<HTMLInputElement>('range');
const code = el<HTMLInputElement>('code');
const password = el<HTMLInputElement>('password');
const onlyCode = el<HTMLInputElement>('only-code');
const sendButton = el<HTMLButtonElement>('send');

let state: State = 'idle';
let items: Item[] = [];
let unread: string[] = []; // dropped, but the browser could not open them
let hours = cfg.hours;
let transfer: Transfer | null = null;
let result: Published | null = null;
let ends = 0; // by this device's own clock, which may well be wrong

const setFlood = (level: number) => scene.fill(level);

/* ── states ── */

/** The disc is made of the same water, and now and then it drips. */
const drop = {
  x: () => dial.getBoundingClientRect().left + dial.offsetWidth / 2,
  y: () => dial.getBoundingClientRect().top + dial.offsetHeight * 0.93,
  phase: () => (performance.now() % 2800) / 2800,
  fall: 0.2,
  onRelease: () => disc.poke(Math.PI / 2, 60, 0.22),
};
scene.rest(0, 0.024);

function go(next: State) {
  state = next;
  app.dataset.state = next;
  for (const view of app.querySelectorAll<HTMLElement>('[data-view]')) {
    view.inert = view.dataset.view !== next;
  }
  const setting = next === 'set';
  el('pick-label').hidden = el('pick').hidden = setting;
  el('time-label').hidden = range.hidden = !setting;
  if (setting) paintHours(hours);
  if (next === 'idle') {
    disc.become('full');
    disc.set(cfg.max);
    word('Subir');
  }
  disc.active = next === 'idle' || setting;
  scene.drip(next === 'idle' ? drop : null);
  if (setting && !reduced()) {
    [...app.querySelector('[data-view="set"]')!.children].forEach((child, i) =>
      child.animate(
        { opacity: [0, 1], transform: ['translateX(3rem)', 'none'] },
        { duration: 700, delay: 260 + i * 60, easing: 'cubic-bezier(0.16,1,0.3,1)', fill: 'backwards' },
      ),
    );
  }
}

/** Each letter is its own element, so it can widen as the pointer passes. */
let letters: HTMLElement[] = [];
function word(text: string, wait = 0) {
  const host = el('pick-word');
  if (host.textContent === text) return;
  host.style.setProperty('--wait', `${wait}ms`);
  letters = [...text].map((char, i) => {
    const letter = document.createElement('i');
    letter.textContent = char;
    letter.style.setProperty('--i', String(i));
    return letter;
  });
  host.replaceChildren(...letters);
}

addEventListener('pointermove', (event) => {
  if (state !== 'idle' || event.pointerType !== 'mouse') return;
  for (const letter of letters) {
    const box = letter.getBoundingClientRect();
    const gap = Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
    letter.style.setProperty('--near', Math.exp(-((gap / (box.height * 0.9)) ** 2)).toFixed(2));
  }
}, { passive: true });

/* the hint takes turns telling you everything the disc accepts */
const hints = ['suelta o elige<br>un archivo', 'suelta una carpeta<br>entera', 'pega una captura<br>con Ctrl+V'];
if (matchMedia('(pointer: coarse)').matches) hints.length = 0;
let hint = 0;
if (hints.length && !reduced()) {
  setInterval(async () => {
    if (state !== 'idle' || document.hidden) return;
    const line = el('pick-hint');
    const easing = 'cubic-bezier(0.16,1,0.3,1)';
    await line.animate({ transform: ['none', 'translateY(-105%)'] }, { duration: 300, easing: 'ease-in' }).finished;
    hint = (hint + 1) % hints.length;
    line.innerHTML = hints[hint]!;
    line.animate({ transform: ['translateY(105%)', 'none'] }, { duration: 600, easing });
  }, 3600);
}

function paintHours(value: number) {
  const changed = el('hours').textContent !== String(value);
  const up = value > hours;
  hours = value;
  range.value = String(value);
  range.setAttribute('aria-valuetext', value === 1 ? '1 hora' : `${value} horas`);
  el('hours').textContent = String(value);
  el('unit').textContent = value === 1 ? 'hora' : 'horas';
  disc.become('pie');
  disc.set(value);
  if (changed) {
    disc.poke((value / cfg.max) * Math.PI * 2 - Math.PI / 2, 22, 0.35);
    navigator.vibrate?.(4);
  }
  if (changed && !reduced()) {
    el('hours').animate(
      { transform: [`translateY(${up ? 22 : -22}%)`, 'none'] },
      { duration: 260, easing: 'cubic-bezier(0.16,1,0.3,1)' },
    );
  }
}

/* ── choosing files ── */

function add(incoming: Item[]) {
  if (state === 'send' || !incoming.length) return;
  if (state === 'done') restart();
  // same name is not same file: every pasted screenshot is called image.png
  const key = ({ path, file }: Item) => `${path}|${file.size}|${file.lastModified}`;
  const known = new Set(items.map(key));
  items.push(...incoming.filter((item) => !known.has(key(item))));
  if (items.length > cfg.maxFiles) {
    items.length = cfg.maxFiles;
    say(`Caben ${cfg.maxFiles} archivos por envío. El resto se ha quedado fuera.`);
  }

  const bytes = items.reduce((sum, item) => sum + item.file.size, 0);
  el('name').replaceChildren(...nameParts(title()).flatMap((part) => [part, document.createElement('wbr')]));
  el('size').textContent = items.length > 1 && !/^\d+ archivos$/.test(title()) ? `${items.length} archivos, ${formatBytes(bytes)}` : formatBytes(bytes);

  const over = cfg.cap > 0 && bytes > cfg.cap;
  const note = el('over');
  note.hidden = !over;
  sendButton.disabled = over;
  if (over) {
    note.textContent = `Pasa del máximo de ${cfg.capText}. `;
    if (cfg.login) {
      const link = document.createElement('a');
      link.dataset.astroPrefetch = 'false';
      link.href = '/api/auth/login';
      link.textContent = `Entra con ${cfg.login} para subir sin límite.`;
      note.append(link);
    }
  }
  if (state !== 'set') go('set');
  disc.swallow(incoming.length);
}

/** Stays on screen until the upload is started over: the folder is not whole. */
function warnUnread(paths: string[]) {
  const have = new Set(items.map((item) => item.path));
  unread = [...new Set([...unread, ...paths])].filter((path) => !have.has(path));
  const note = el('unread');
  note.hidden = !unread.length;
  note.textContent = unread.length ? unreadText(unread) : '';
  note.title = unread.join('\n');
}

function unreadText(paths: string[]): string {
  const names = paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` y ${paths.length - 3} más` : '');
  return paths.length === 1
    ? `No se ha podido leer ${names}. No se subirá.`
    : `No se han podido leer ${paths.length} elementos y no se subirán: ${names}.`;
}

function title(): string {
  if (items.length === 1) return items[0]!.file.name;
  const roots = new Set(items.map((item) => item.path.split('/')[0]!));
  return roots.size === 1 ? [...roots][0]! : `${items.length} archivos`;
}

function restart() {
  items = [];
  unread = [];
  warnUnread([]);
  result = null;
  password.value = '';
  hide();
  onlyCode.checked = false;
  hours = cfg.hours;
  setFlood(0);
  go('idle');
}

for (const name of ['files', 'folders'] as const) {
  const input = el<HTMLInputElement>(name);
  input.addEventListener('change', () => {
    add([...input.files!].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
    input.value = '';
  });
}
el('pick').addEventListener('click', () => el('files').click());
el('folder').addEventListener('click', () => el('folders').click());
el('reset').addEventListener('click', restart);

/* dragging anywhere floods the page; there is no target to aim at */
let depth = 0;
const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');
const dragging = (on: boolean) => {
  if (state === 'send' || state === 'done') return;
  scene.from('bottom');
  setFlood(on ? 1 : 0);
  disc.hungry = on;
  if (state === 'idle') word(on ? 'Suelta' : 'Subir');
};
addEventListener('dragenter', (event) => {
  if (hasFiles(event) && depth++ === 0) dragging(true);
});
addEventListener('dragleave', (event) => {
  if (hasFiles(event) && --depth <= 0) { depth = 0; dragging(false); }
});
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', async (event) => {
  event.preventDefault();
  depth = 0;
  dragging(false);
  if (!event.dataTransfer || !hasFiles(event) || state === 'send') return;
  // one more than fits, so `add` can tell that something was left out
  const dropped = await readDrop(event.dataTransfer, cfg.maxFiles + 1);
  if (dropped.items.length) {
    add(dropped.items);
    warnUnread(dropped.unread);
  } else say(dropped.unread.length ? unreadText(dropped.unread) : 'Esa carpeta está vacía.', 7000);
});
addEventListener('paste', (event) => {
  const files = [...(event.clipboardData?.files ?? [])];
  if (!files.length) return;
  event.preventDefault();
  add(files.map((file) => ({ file, path: file.name })));
});

/* ── the dial ── */

const clamp = (value: number) => Math.min(cfg.max, Math.max(cfg.min, value));

function fromPointer(event: PointerEvent, first: boolean) {
  const box = dial.getBoundingClientRect();
  const dx = event.clientX - (box.left + box.width / 2);
  const dy = event.clientY - (box.top + box.height / 2);
  if (Math.hypot(dx, dy) < box.width * 0.06) return;
  const turn = (Math.atan2(dx, -dy) / (Math.PI * 2) + 1) % 1;
  let value = Math.round(turn * cfg.max) || cfg.max;
  // while dragging, crossing twelve o'clock must not jump from full to empty
  if (!first && Math.abs(value - hours) > cfg.max / 2) value = value > hours ? cfg.min : cfg.max;
  if (clamp(value) !== hours) paintHours(clamp(value));
}

range.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  el('turn').classList.add('is-off');
  range.dataset.mouse = ''; // the ring is for keyboards
  range.focus({ preventScroll: true });
  range.setPointerCapture(event.pointerId);
  fromPointer(event, true);
});
range.addEventListener('pointermove', (event) => {
  if (range.hasPointerCapture(event.pointerId)) fromPointer(event, false);
});
range.addEventListener('keydown', () => delete range.dataset.mouse);
range.addEventListener('input', () => {
  el('turn').classList.add('is-off');
  paintHours(Number(range.value));
});
// a mouse wheel moves in big steps and a trackpad in many tiny ones
let rolled = 0;
range.addEventListener('wheel', (event) => {
  event.preventDefault();
  rolled += event.deltaMode ? event.deltaY * 40 : event.deltaY;
  if (Math.abs(rolled) < 40) return;
  paintHours(clamp(hours + (rolled < 0 ? 1 : -1)));
  rolled = 0;
}, { passive: false });

/* ── password ── */

const reveal = el('reveal');
const hide = () => {
  password.type = 'password';
  reveal.textContent = 'Ver';
  reveal.hidden = !password.value;
};
password.addEventListener('input', () => (reveal.hidden = !password.value));
reveal.addEventListener('click', () => {
  if (password.type === 'text') return hide();
  password.type = 'text';
  reveal.textContent = 'Ocultar';
});

/* ── sending ── */

app.querySelector('form')!.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state !== 'set' || sendButton.disabled) return;

  const total = items.reduce((sum, item) => sum + item.file.size, 0);
  const started = performance.now();
  let painted = 0;
  go('send');
  progress.begin('bottom', title());

  transfer = new Transfer(
    items,
    {
      kind: items.length > 1 || items[0]!.path.includes('/') ? 'folder' : 'file',
      name: title(),
      ttlHours: hours,
      password: password.value,
      requireCode: onlyCode.checked,
    },
    (sent) => {
      const now = performance.now();
      const ratio = total ? sent / total : 1;
      progress.update(ratio);
      if (now - painted < 250 && sent < total) return;
      painted = now;
      const speed = sent / ((now - started) / 1000);
      progress.note(ratio < 1
        ? `${formatRate(speed)}, quedan ${formatEta((total - sent) / speed)}`
        : 'Terminando');
    },
    cfg.direct,
  );

  try {
    result = await transfer.run();
    ends = Date.now() + result.ttlHours * 3_600_000;
    await progress.complete();
    finish();
  } catch (error) {
    progress.end();
    setFlood(0);
    go('set');
    if ((error as Error).name !== 'AbortError') say((error as Error).message, 7000);
  } finally {
    transfer = null;
  }
});

progress.onCancel(() => transfer?.cancel());
addEventListener('beforeunload', (event) => {
  if (state === 'send') event.preventDefault();
});

/* ── done ── */

const left = () => {
  if (!result) return;
  const ms = ends - Date.now();
  if (ms <= 0) return restart();
  el('left').textContent = `Se borra en ${formatDuration(Math.ceil(ms / 60_000) * 60_000)}`;
};
setInterval(left, 20_000);

function finish() {
  if (!result) return;
  el('done-name').textContent = result.name;
  left();
  const shown = el('letters');
  shown.setAttribute('aria-label', `Copiar el código ${[...result.code].join(' ')}`);
  shown.replaceChildren(
    ...[...result.code].map((letter) => Object.assign(document.createElement('span'), { textContent: letter })),
  );
  drawQr(el('qr'), address());
  el('share').hidden = !(typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches);
  go('done');
  if (!reduced()) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const started = performance.now();
    // the code spins like a lock and each letter drops into place
    const spin = (now: number) => {
      if (state !== 'done' || !result) return;
      const code = result.code;
      let moving = false;
      [...shown.children].forEach((letter, i) => {
        const settled = now - started > 420 + i * 130;
        moving ||= !settled;
        letter.textContent = settled ? code[i]! : alphabet[Math.floor(now / 45 + i * 7) % alphabet.length]!;
      });
      if (moving) requestAnimationFrame(spin);
    };
    requestAnimationFrame(spin);
    [...shown.children].forEach((letter, i) =>
      letter.animate(
        { opacity: [0, 1, 1], transform: ['translateY(70%) scaleY(0.2)', 'translateY(-6%) scaleY(1.06)', 'none'] },
        { duration: 720, delay: 120 + i * 70, easing: 'cubic-bezier(0.16,1,0.3,1)', fill: 'backwards' },
      ),
    );
  }
}

const address = () => `${location.origin}/d/${result!.slug}`;

el('share').addEventListener('click', () => {
  if (result) navigator.share({ title: result.name, url: address() }).catch(() => {});
});

const copyCode = () => result && copy(result.code, el('copy-code'));
el('letters').addEventListener('click', copyCode);
el('copy-code').addEventListener('click', copyCode);
el('copy-link').addEventListener('click', () => {
  if (result) void copy(address(), el('copy-link-text'));
});
el('again').addEventListener('click', restart);
let sure = 0;
el('delete').addEventListener('click', async () => {
  if (!result) return;
  if (!sure) {
    el('delete').textContent = '¿Seguro? Borrar';
    sure = window.setTimeout(() => { sure = 0; el('delete').textContent = 'Borrar ya'; }, 3000);
    return;
  }
  clearTimeout(sure);
  sure = 0;
  el('delete').textContent = 'Borrar ya';
  const res = await fetch(`/api/bundle/${result.slug}`, { method: 'DELETE', headers: { 'content-type': 'application/json', 'x-kload-manage': result.manage }, body: '{}' }).catch(() => null);
  if (!res?.ok) return say('No se ha podido borrar. Inténtalo otra vez.');
  restart();
  say('Borrado.', 2000);
});

/* ── opening someone else's code ── */

const slots = [...app.querySelectorAll<HTMLElement>('.code__slots i')];

function paintCode() {
  code.value = code.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);
  slots.forEach((slot, i) => {
    slot.textContent = code.value[i] ?? '';
    slot.classList.toggle('is-set', i < code.value.length);
    slot.classList.toggle('is-next', i === code.value.length);
  });
}

let opening = false;
code.addEventListener('input', async () => {
  paintCode();
  if (code.value.length < 6 || opening) return;
  opening = true;
  try {
    const res = await fetch('/api/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: code.value }),
    });
    const data = await res.json();
    if (data.ok) {
      location.assign(`/d/${data.slug}`);
      return;
    }
    say(data.error);
  } catch {
    say('El servidor no responde. Inténtalo otra vez.');
  } finally {
    opening = false;
  }
  shake(el('code-box'));
  code.value = '';
  paintCode();
});
// maxlength would cut a pasted "ABC-DEF" before it could be cleaned
code.addEventListener('paste', (event) => {
  const text = event.clipboardData?.getData('text') ?? '';
  if (!text) return;
  event.preventDefault();
  code.value = text.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);
  code.dispatchEvent(new Event('input'));
});
// the caret is hidden, so keep it at the end where the next slot is drawn
code.addEventListener('focus', () => code.setSelectionRange(6, 6));
code.addEventListener('click', () => code.setSelectionRange(6, 6));

// on the home screen, just start typing
addEventListener('keydown', (event) => {
  if (state !== 'idle' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (/^[a-zA-Z]$/.test(event.key) && document.activeElement !== code) code.focus();
});

paintCode();
word('Subir', 350);
addEventListener('pageshow', (event) => {
  if (event.persisted) { code.value = ''; paintCode(); }
});

