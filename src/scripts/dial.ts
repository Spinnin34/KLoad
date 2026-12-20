/**
 * The KLoad disc, drawn on a canvas and simulated rather than keyframed.
 *
 * Its outline is a closed chain of springs: it leans toward the pointer,
 * ripples when touched and settles by itself. Units are the dial's own, where
 * 100 is half its width.
 *
 *   full   a solid disc (home)
 *   pie    a clock you turn (choosing hours)
 */
import { reduced } from './ui';

export type Mode = 'full' | 'pie';

const RED = '#ff1f1f';
const TAU = Math.PI * 2;
const POINTS = 96;
const R = 76;
const RING = 87;
const SPREAD = 1.5; // the canvas is this much larger than the dial, for overshoot
const STEP = 1 / 120;

interface Speck { a: number; r: number; v: number; spin: number; size: number }

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const bell = (x: number, width: number) => Math.exp(-((x / width) ** 2));

export class Dial {
  hungry = false;
  private paused = false;
  private mode: Mode;
  private max: number;
  private target: number;
  private value = 0;
  private speed = 0;
  private grow = 0;
  private growV = 0;
  private open = 0; // 0 solid disc, 1 clock face
  private off = new Float32Array(POINTS);
  private vel = new Float32Array(POINTS);
  private specks: Speck[] = [];
  private px = 0;
  private py = 0;
  private near = 0;
  private hasPointer = false;
  private born = 0;
  private last = 0;
  private lag = 0;
  private ctx: CanvasRenderingContext2D;
  private still = reduced();

  constructor(private host: HTMLElement, private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.mode = host.dataset.mode as Mode;
    this.max = Number(host.dataset.max);
    this.target = Number(host.dataset.value);
    if (this.mode === 'full') this.value = this.target;

    new ResizeObserver(() => {
      const size = Math.round(host.offsetWidth * SPREAD * Math.min(2, devicePixelRatio));
      if (size && canvas.width !== size) canvas.width = canvas.height = size;
      if (this.still) this.snap();
    }).observe(host);

    if (this.still) {
      host.dataset.awake = '';
      return;
    }
    addEventListener('pointermove', (event) => {
      const box = host.getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width - 0.5) * 200;
      const y = ((event.clientY - box.top) / box.height - 0.5) * 200;
      this.px = x;
      this.py = y;
      this.hasPointer = true;
    }, { passive: true });
    const leave = () => (this.hasPointer = false);
    document.documentElement.addEventListener('pointerleave', leave);
    addEventListener('pointerup', (event) => event.pointerType !== 'mouse' && leave());
    host.addEventListener('pointerdown', () => this.poke(Math.atan2(this.py, this.px), -90));
    requestAnimationFrame((now) => {
      host.dataset.awake = ''; // the label waits for the disc, however late it starts
      this.frame(now);
    });
  }

  set(value: number): void {
    this.target = value;
    if (this.still) this.snap();
  }

  become(mode: Mode): void {
    this.mode = mode;
    if (this.still) this.snap();
  }

  set active(on: boolean) {
    if (this.paused === !on) return;
    this.paused = !on;
    if (on && !this.still) {
      this.last = 0;
      requestAnimationFrame(this.frame);
    }
  }

  /** Push the outline at an angle; it ripples round and dies away. */
  poke(angle: number, force: number, width = 0.5): void {
    for (let i = 0; i < POINTS; i += 1) {
      this.vel[i]! += force * bell(wrap((i / POINTS) * TAU - angle), width);
    }
  }

  /** Files spiral in from outside and the disc gulps as each one lands. */
  swallow(count: number): void {
    if (this.still) return;
    const n = Math.min(28, 8 + count);
    for (let i = 0; i < n; i += 1) {
      this.specks.push({
        a: Math.random() * TAU, r: 118 + Math.random() * 28, v: -20 - Math.random() * 50,
        spin: 1.2 + Math.random() * 1.4, size: 2.4 + Math.random() * 3.4,
      });
    }
  }

  private snap(): void {
    this.value = this.target;
    this.grow = 1;
    this.born = 9;
    this.open = this.mode === 'pie' ? 1 : 0;
    this.draw(0);
  }

  private frame = (now: number): void => {
    if (this.paused) return;
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : STEP;
    this.last = now;
    this.born += dt;
    for (this.lag += dt; this.lag >= STEP; this.lag -= STEP) this.step(now / 1000);
    this.draw(now / 1000);
    requestAnimationFrame(this.frame);
  };

  private step(t: number): void {
    const { off, vel } = this;

    this.growV += ((1 - this.grow) * 130 - this.growV * 13) * STEP;
    this.grow += this.growV * STEP;
    this.speed += ((this.target - this.value) * 170 - this.speed * 21) * STEP;
    this.value += this.speed * STEP;
    this.open += ((this.mode === 'pie' ? 1 : 0) - this.open) * 7 * STEP;

    const dist = Math.hypot(this.px, this.py);
    const reach = this.hasPointer ? Math.max(0, 1 - Math.max(0, dist - R) / 95) * Math.min(1, dist / 45) : 0;
    this.near += (reach - this.near) * 9 * STEP;
    const at = Math.atan2(this.py, this.px);
    // a clock has to stay readable, so it bends less than the plain disc
    const pull = this.near * (9.5 - this.open * 6.5);

    for (let i = 0; i < POINTS; i += 1) {
      const a = (i / POINTS) * TAU;
      const breath = Math.sin(a * 3 + t * 1.1) * 0.55 + Math.sin(a * 2 - t * 0.8) * 0.65;
      const beat = this.hungry ? Math.sin(t * 9 - a * 4) * 2.4 : 0;
      const goal = pull * bell(wrap(a - at), 0.62) - pull * 0.16 + breath * (1 - this.open * 0.7) + beat;
      const sides = off[(i + 1) % POINTS]! + off[(i + POINTS - 1) % POINTS]! - 2 * off[i]!;
      vel[i]! += ((goal - off[i]!) * 95 + sides * 1500 - vel[i]! * 6.5) * STEP;
    }
    for (let i = 0; i < POINTS; i += 1) off[i]! += vel[i]! * STEP;

    this.specks = this.specks.filter((s) => {
      s.v -= 300 * STEP;
      s.r += s.v * STEP;
      s.a += s.spin * STEP;
      if (s.r > this.radius - 2) return true;
      this.poke(s.a, 34 + s.size * 8, 0.3);
      return false;
    });

  }

  /** Without the ring around it, the disc takes that room. */
  private get radius(): number {
    return R + (1 - this.open) * 11;
  }

  private edge(angle: number): number {
    const at = (((angle / TAU) % 1) + 1) % 1 * POINTS;
    const i = Math.floor(at) % POINTS;
    const f = at - Math.floor(at);
    return this.off[i]! * (1 - f) + this.off[(i + 1) % POINTS]! * f;
  }

  private outline(): void {
    const { ctx } = this;
    ctx.beginPath();
    for (let i = 0; i <= POINTS * 2; i += 1) {
      const a = (i / (POINTS * 2)) * TAU;
      const r = Math.max(0, (this.radius + this.edge(a)) * this.grow);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
  }

  private draw(t: number): void {
    const { ctx, canvas, max } = this;
    const k = canvas.width / (200 * SPREAD);
    ctx.setTransform(k, 0, 0, k, canvas.width / 2, canvas.height / 2);
    ctx.clearRect(-150, -150, 300, 300);
    ctx.fillStyle = ctx.strokeStyle = RED;

    const share = Math.max(0, Math.min(1, this.value / max));

    /* body */
    this.outline();
    if (share > 0.998) ctx.fill();
    else {
      ctx.save();
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 130, -Math.PI / 2, -Math.PI / 2 + share * TAU);
      ctx.fill();
      ctx.restore();
    }

    /* ring: five marks an hour, the hour itself longer */
    const marks = max * 5;
    const at = Math.atan2(this.py, this.px);
    const hand = ((Date.now() / 1000) % 60 / 60) * TAU - Math.PI / 2;
    for (let i = 0; this.open > 0.01 && i < marks; i += 1) {
      const turn = i / marks;
      const shown = Math.max(0, Math.min(1, this.open * 2.2 - turn * 1.1));
      if (!shown) continue;
      const a = turn * TAU - Math.PI / 2;
      const hour = i % 5 === 0;
      const lit = turn < share - 0.0001 || share > 0.998;
      let length = hour ? 7 : 3;
      length += this.near * 11 * bell(wrap(a - at), 0.24);
      if (!this.still) length += 5 * bell(wrap(a - hand), 0.07);
      length += this.open * 9 * bell(wrap(a + Math.PI / 2 - share * TAU), 0.035);
      if (this.hungry) length += 5 + 5 * Math.sin(t * 12 - turn * TAU * 6);
      const from = RING + this.edge(a) * 0.85 + (1 - shown) * 16;
      ctx.globalAlpha = (lit ? 1 : 0.3) * this.open;
      ctx.lineWidth = hour ? 2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * from, Math.sin(a) * from);
      ctx.lineTo(Math.cos(a) * (from + length * shown), Math.sin(a) * (from + length * shown));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    for (const s of this.specks) {
      ctx.save();
      ctx.translate(Math.cos(s.a) * s.r, Math.sin(s.a) * s.r);
      ctx.rotate(s.a * 3);
      ctx.fillRect(-s.size / 2, -s.size * 0.62, s.size, s.size * 1.24); // little sheets of paper
      ctx.restore();
    }
  }
}

const mounted = new WeakMap<HTMLElement, Dial>();

export function dialOf(host: HTMLElement): Dial {
  let dial = mounted.get(host);
  if (!dial) {
    dial = new Dial(host, host.querySelector('canvas')!);
    mounted.set(host, dial);
  }
  return dial;
}
