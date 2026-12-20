/** Small things every screen shares. */

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

let timer = 0;
export function say(message: string, ms = 4500): void {
  const strip = document.getElementById('strip')!;
  strip.textContent = message;
  strip.classList.add('is-on');
  clearTimeout(timer);
  timer = window.setTimeout(() => strip.classList.remove('is-on'), ms);
}

export function shake(element: HTMLElement): void {
  element.classList.remove('shake');
  void element.offsetWidth;
  element.classList.add('shake');
}

/** Copies, and lets the control itself say so. */
export async function copy(value: string, label: HTMLElement): Promise<void> {
  let done = true;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // plain http has no clipboard API
    const area = document.createElement('textarea');
    area.value = value;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    done = document.execCommand('copy');
    area.remove();
  }
  if (!done) return say('No se ha podido copiar. Selecciónalo a mano.');
  label.dataset.text ??= label.textContent!;
  label.textContent = 'Copiado';
  setTimeout(() => (label.textContent = label.dataset.text!), 1600);
}

// the hover disc of a button opens from the pointer
for (const type of ['pointerover', 'pointerout'] as const) {
  document.addEventListener(type, (event) => {
    const button = (event.target as Element).closest?.<HTMLElement>('.btn');
    if (!button) return;
    const box = button.getBoundingClientRect();
    button.style.setProperty('--x', `${event.clientX - box.left}px`);
    button.style.setProperty('--y', `${event.clientY - box.top}px`);
  });
}

const authError = new URLSearchParams(location.search).get('auth_error');
if (authError) {
  say('No se ha podido iniciar sesión. Inténtalo otra vez.');
  history.replaceState(null, '', location.pathname);
}
