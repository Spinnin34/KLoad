/** One to a hundred, on rolling digits, over the liquid. Real bytes only. */
import { scene } from './scene';
import { reduced } from './ui';

const root = document.querySelector<HTMLElement>('[data-progress]')!;
const part = (name: string) => root.querySelector<HTMLElement>(`[data-p="${name}"]`)!;
const columns = [...root.querySelectorAll<HTMLElement>('[data-column]')]; // units, tens, hundreds
const title = document.title;

let goal = 0;
let shown = 0;
let running = false;
let reached: (() => void) | null = null;
let lock: { release(): Promise<void> } | null = null;

export function begin(side: 'top' | 'bottom', name: string): void {
  part('name').textContent = name;
  note('Empezando');
  part('cancel').hidden = false;
  goal = shown = 0;
  paint();
  scene.from(side);
  scene.stream(true);
  running = true;
  root.inert = false;
  root.classList.add('is-on');
  // a phone that goes to sleep kills the transfer
  (navigator as any).wakeLock?.request('screen').then((l: typeof lock) => (running ? (lock = l) : l?.release()), () => {});
  let last = 0;
  const frame = (now: number) => {
    if (!running) return;
    const dt = last ? Math.min(1, (now - last) / 1000) : 0.016;
    last = now;
    const before = Math.floor(shown / 25);
    const gap = goal - shown;
    // quick enough to keep up, capped so every number is seen going by
    shown += Math.min(gap, Math.max(gap * 7, 4) * dt, 85 * dt);
    if (reduced() || goal - shown < 0.004) shown = goal;
    if (Math.floor(shown / 25) !== before) scene.surge();
    paint();
    scene.fill(shown / 100);
    if (shown >= 100 && reached) {
      reached();
      reached = null;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function paint(): void {
  const whole = Math.max(1, Math.floor(shown));
  // a number holds still to be read, then snaps over to the next one
  const late = Math.max(0, (Math.max(1, shown) % 1) - 0.55) / 0.45;
  const roll = whole + late * late * (3 - 2 * late);
  const units = roll % 10;
  const tens = Math.floor(roll / 10) % 10 + Math.max(0, units - 9);
  const hundreds = Math.floor(roll / 100) + Math.max(0, (roll % 100) - 99);
  [units, tens, hundreds].forEach((at, i) => {
    (columns[i]!.firstElementChild as HTMLElement).style.transform = `translateY(${-at * 0.78}em)`;
    columns[i]!.classList.toggle('is-in', i === 0 || roll > (i === 1 ? 9 : 99));
  });
  root.setAttribute('aria-valuenow', String(whole));
  if (running) document.title = `${whole}% ${title}`;
}

function jump(): void {
  shown = goal;
  paint();
  scene.fill(shown / 100);
}

/** 100 is only ever shown once the other side has confirmed. */
export function update(ratio: number): void {
  goal = Math.min(99, Math.max(goal, Math.floor(ratio * 100)));
  if (document.hidden && running) jump(); // the tab title is all there is to see
}

export function note(text: string): void {
  part('note').textContent = text;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function complete(): Promise<void> {
  goal = 100;
  part('cancel').hidden = true;
  if (document.hidden) {
    // frames do not run in a background tab, so nothing here may wait for one
    jump();
    return end();
  }
  // the browser may be starving this page of frames: the result cannot wait on that
  await Promise.race([new Promise<void>((resolve) => (reached = resolve)), wait(2500)]);
  reached = null;
  jump();
  scene.stream(false);
  navigator.vibrate?.(18);
  await wait(reduced() ? 300 : 520);
  if (!reduced()) {
    // the number leaves through the top of its window, with nothing behind it
    const next = columns.map((column, i) => column.querySelectorAll('i')[i === 2 ? 2 : 1]!);
    for (const digit of next) digit.style.visibility = 'hidden';
    const gone = [...columns].reverse().map((column, i) =>
      column.firstElementChild!.animate(
        { translate: ['0 0', '0 -0.8em'] },
        { duration: 520, delay: i * 70, easing: 'cubic-bezier(0.76,0,0.18,1)', fill: 'forwards' },
      ),
    );
    await Promise.race([gone.at(-1)!.finished, wait(1200)]);
    setTimeout(() => { // once the view has faded
      for (const animation of gone) animation.cancel();
      for (const digit of next) digit.style.visibility = '';
    }, 400);
  }
  end();
}

export function end(): void {
  running = false;
  reached = null;
  root.inert = true;
  root.classList.remove('is-on');
  scene.stream(false);
  document.title = title;
  void lock?.release();
  lock = null;
}

export const onCancel = (run: () => void) => part('cancel').addEventListener('click', run);
