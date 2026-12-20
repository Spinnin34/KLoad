/**
 * The red water.
 *
 * Two bodies of it share the page: one hangs from the top, one lies at the
 * bottom. Each surface is a row of springs, so drops and the pointer leave
 * real ripples that travel and fade. Uploading raises the lower one,
 * downloading lets the upper one fall.
 *
 * The canvas is blended with "difference": whatever it covers turns black on
 * red. Inside it, "xor" does the same for the sheets drawn over the water.
 */
import { reduced } from './ui';

const RED = '#ff1f1f';
const TAU = Math.PI * 2;
const GAP = 8; // pixels between springs
const STEP = 1 / 120;

interface Sheet { x: number; y: number; v: number; size: number; a: number; spin: number; sway: number }
interface Bead { x: number; y: number; vx: number; vy: number; r: number }

/** A drop that repeats. Phase runs 0 to 1 and the drop lands exactly at 1. */
export interface Leak {
  x(): number;
  /** Where it falls from; the hanging water when omitted. */
  y?(): number;
  phase(): number;
  /** Share of the cycle spent falling. */
  fall: number;
  onRelease?(): void;
}

const bell = (d: number, width: number) => Math.exp(-((d / width) ** 2));

class Surface {
  level = 0;
  speed = 0;
  target = 0;
  rest = 0;
  lift = new Float32Array(0);
  vel = new Float32Array(0);

  resize(width: number): void {
    const n = Math.ceil(width / GAP) + 2;
    this.lift = new Float32Array(n);
    this.vel = new Float32Array(n);
  }

  push(x: number, force: number, width: number): void {
    const { vel } = this;
    const from = Math.max(0, Math.floor((x - width * 3) / GAP));
    const to = Math.min(vel.length - 1, Math.ceil((x + width * 3) / GAP));
    for (let i = from; i <= to; i += 1) vel[i]! += force * bell(i * GAP - x, width);
  }

  at(x: number): number {
    const f = Math.max(0, Math.min(this.lift.length - 1.001, x / GAP));
    const i = Math.floor(f);
    return this.lift[i]! + (this.lift[i + 1]! - this.lift[i]!) * (f - i);
  }

  step(): void {
    const { lift, vel } = this;
    this.speed += ((this.target - this.level) * 150 - this.speed * 24) * STEP;
    this.level += this.speed * STEP;
    const last = lift.length - 1;
    for (let i = 0; i <= last; i += 1) {
      const sides = lift[Math.max(0, i - 1)]! + lift[Math.min(last, i + 1)]! - 2 * lift[i]!;
      vel[i]! += (sides * 1500 - lift[i]! * 14 - vel[i]! * 1.5) * STEP;
    }
    for (let i = 0; i <= last; i += 1) lift[i]! += vel[i]! * STEP;
  }
}

export class Scene {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private top = new Surface();
  private low = new Surface();
  private main = this.low;
  private chop = 0;
  private flow = false;
  private spawn = 0;
  private sheets: Sheet[] = [];
  private beads: Bead[] = [];
  private leak: Leak | null = null;
  private leakX = 0;
  private leakY: number | null = null;
  private phase = 0;
  private falling = false;
  private last = 0;
  private lag = 0;
  private awake = false;
  private small = 1; // drops shrink on narrow pages
  private pointer: { x: number; y: number } | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    const fit = () => {
      const k = Math.min(2, devicePixelRatio);
      this.w = innerWidth;
      this.h = innerHeight;
      this.small = this.w < 700 ? 0.68 : 1;
      canvas.width = Math.round(this.w * k);
      canvas.height = Math.round(this.h * k);
      this.ctx.setTransform(k, 0, 0, k, 0, 0);
      this.top.resize(this.w);
      this.low.resize(this.w);
      if (this.leak) this.aim();
      this.draw(performance.now() / 1000);
    };
    fit();
    addEventListener('resize', fit);
    if (reduced()) return;
    addEventListener('pointermove', ({ clientX: x, clientY: y }) => {
      const was = this.pointer;
      this.pointer = { x, y };
      if (!was || !this.awake) return;
      const dx = Math.max(-60, Math.min(60, x - was.x));
      const dy = Math.max(-60, Math.min(60, y - was.y));
      const speed = Math.hypot(dx, dy);
      const t = this.last / 1000;
      if (Math.abs(y - this.line(this.top, x, t)) < 70) this.top.push(x, dy * 5 + speed * 1.5, 30);
      if (Math.abs(this.h - y - this.line(this.low, x, t)) < 70) this.low.push(x, -dy * 5 + speed * 1.5, 30);
    }, { passive: true });
  }

  /** How much water the page holds when nothing is happening, 0 to 1. */
  rest(top: number, low: number): void {
    this.top.rest = this.top.target = top;
    this.low.rest = this.low.target = low;
    this.wake();
  }

  /** 0 is back to rest, 1 is the whole page. */
  fill(level: number): void {
    this.chop = Math.min(1, this.chop + Math.abs(level - this.main.target) * 2);
    this.main.target = Math.max(this.main.rest, level);
    const other = this.main === this.low ? this.top : this.low;
    other.target = level > 0 ? 0 : other.rest;
    this.wake();
  }

  from(side: 'top' | 'bottom'): void {
    this.main = side === 'top' ? this.top : this.low;
  }

  /** While files are moving, they are visible in the water. */
  stream(on: boolean): void {
    this.flow = on;
    this.wake();
  }

  drip(leak: Leak | null): void {
    this.leak = reduced() ? null : leak;
    this.falling = false;
    if (!this.leak) return;
    this.aim();
    this.phase = this.leak.phase();
    this.wake();
  }

  surge(): void {
    this.chop = 1;
    for (let i = 0; i < 5; i += 1) this.main.push(Math.random() * this.w, (Math.random() - 0.3) * 320, 70);
  }

  private aim(): void {
    this.leakX = this.leak!.x();
    this.leakY = this.leak!.y?.() ?? null;
  }

  private splash(): void {
    this.low.push(this.leakX, -420, 13);
    const y = this.h - this.line(this.low, this.leakX, this.last / 1000);
    for (let i = 0; i < 6; i += 1) {
      this.beads.push({
        x: this.leakX, y, r: (1.6 + Math.random() * 2.8) * this.small,
        vx: (Math.random() - 0.5) * 190, vy: -130 - Math.random() * 190,
      });
    }
  }

  private wake(): void {
    if (reduced()) {
      for (const s of [this.top, this.low]) s.level = s.target;
      this.draw(0);
      return;
    }
    if (this.awake) return;
    this.awake = true;
    this.last = 0;
    requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : STEP;
    this.last = now;
    for (this.lag += dt; this.lag >= STEP; this.lag -= STEP) {
      this.top.step();
      this.low.step();
    }
    this.chop += ((this.flow ? 0.35 : 0) - this.chop) * 1.6 * dt;

    if (this.leak) {
      const phase = this.leak.phase();
      const loose = 1 - this.leak.fall;
      if (phase < this.phase) {
        if (this.falling) this.splash();
        this.falling = false;
        this.aim();
      } else if (!this.flow && this.phase < loose && phase >= loose) {
        this.falling = true;
        if (this.leakY == null) this.top.push(this.leakX, -260, 16);
        this.leak.onRelease?.();
      }
      this.phase = phase;
    }
    this.beads = this.beads.filter((b) => {
      b.vy += 900 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      return b.vy < 0 || b.y < this.h - this.line(this.low, b.x, now / 1000);
    });

    this.spawn -= dt;
    if (this.flow && this.spawn <= 0) {
      this.spawn = 0.07 + Math.random() * 0.12;
      const down = this.main === this.top;
      const size = 14 + Math.random() ** 2 * Math.min(64, this.w * 0.09);
      this.sheets.push({
        x: Math.random() * this.w, y: down ? -size : this.h + size, size,
        v: (down ? 1 : -1) * this.h * (0.35 + Math.random() * 0.55),
        a: Math.random() * TAU, spin: (Math.random() - 0.5) * 3, sway: Math.random() * TAU,
      });
    }
    this.sheets = this.sheets.filter((s) => {
      s.y += s.v * dt;
      s.a += s.spin * dt;
      s.sway += dt * 2;
      return s.y > -90 && s.y < this.h + 90;
    });

    const still = (s: Surface) =>
      (s.target === 0 || s.target === 1) && Math.abs(s.target - s.level) < 0.0005 && Math.abs(s.speed) < 0.001;
    if (still(this.top) && still(this.low) && !this.leak && !this.flow && !this.sheets.length) {
      this.awake = false;
      for (const s of [this.top, this.low]) s.level = s.target;
      this.beads = [];
    }
    this.draw(now / 1000);
    if (this.awake) requestAnimationFrame(this.frame);
  };

  /** Depth of the water at x, measured from its own edge of the page. */
  private line(s: Surface, x: number, t: number): number {
    const amp = Math.min(this.h, 900) * (0.0045 + this.chop * 0.055);
    const reach = amp * 2.4;
    const u = x / Math.max(this.w, 700);
    const way = s === this.top ? -1 : 1;
    // only at the very ends does the surface need to clear its own waves
    let y = this.h * s.level + reach * (2 * s.level - 1) ** 5
      + Math.sin(u * 9 + t * 1.7 * way) * amp
      + Math.sin(u * 17 - t * 1.3 * way) * amp * 0.5
      + Math.sin(u * 4 + t * 0.9) * amp * 0.8
      + s.at(x);
    if (s !== this.top) return y;

    if (this.flow || s.level > s.rest + 0.01) {
      // falling water runs ahead of itself in places
      const loose = Math.sin(Math.max(0, Math.min(1, s.level)) * Math.PI);
      for (let i = 0; i < 6; i += 1) {
        const at = (i + 0.5 + Math.sin(i * 12.9) * 0.3) / 6;
        y += this.h * 0.13 * loose * (0.6 + 0.4 * Math.sin(t * 1.3 + i * 2.4)) * (0.4 + ((i * 7) % 5) / 6)
          * bell(x / this.w - at, 0.028);
      }
    } else if (this.leak && this.leakY == null && !this.falling) {
      // the next drop gathers, and narrows as it gets heavy
      const p = Math.min(1, this.phase / (1 - this.leak.fall));
      const grown = p * p * (3 - 2 * p);
      y += (4 + 34 * grown) * this.small * bell(x - this.leakX, (34 - 21 * grown) * this.small);
    }
    return y;
  }

  private draw(t: number): void {
    const { ctx, w, h } = this;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = RED;

    for (const s of [this.top, this.low]) {
      if (s.level < 0.0004) continue;
      const upper = s === this.top;
      ctx.beginPath();
      ctx.moveTo(-4, upper ? -10 : h + 10);
      for (let x = -4; x <= w + 4; x += 4) {
        const y = this.line(s, x, t);
        ctx.lineTo(x, upper ? y : h - y);
      }
      ctx.lineTo(w + 4, upper ? -10 : h + 10);
      ctx.fill();
    }

    if (this.leak && this.falling && !this.flow) {
      const q = Math.max(0, (this.phase - 1 + this.leak.fall) / this.leak.fall);
      const from = this.leakY ?? this.line(this.top, this.leakX, t) + 26 * this.small;
      const y = from + (h - this.line(this.low, this.leakX, t) - from) * q * q;
      const r = (9 - q * 1.5) * this.small;
      const tail = r * (1.5 + q * 2.6);
      const x = this.leakX;
      ctx.beginPath();
      ctx.moveTo(x, y - tail);
      ctx.bezierCurveTo(x + r * 0.25, y - r * 1.2, x + r, y - r * 0.7, x + r, y);
      ctx.arc(x, y, r, 0, Math.PI);
      ctx.bezierCurveTo(x - r, y - r * 0.7, x - r * 0.25, y - r * 1.2, x, y - tail);
      ctx.fill();
    }
    for (const b of this.beads) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, TAU);
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'xor';
    for (const s of this.sheets) {
      const fold = s.size * 0.32;
      const x = s.size * 0.4;
      const y = s.size * 0.52;
      ctx.save();
      ctx.translate(s.x + Math.sin(s.sway) * 18, s.y);
      ctx.rotate(Math.sin(s.a) * 0.5);
      ctx.beginPath();
      ctx.moveTo(-x, -y);
      ctx.lineTo(x - fold, -y);
      ctx.lineTo(x, -y + fold);
      ctx.lineTo(x, y);
      ctx.lineTo(-x, y);
      ctx.fill();
      ctx.restore();
    }
  }
}

/** Deep enough to hold the header, whatever the height of the page. */
export const ceiling = () =>
  Math.max(0.13, (document.querySelector<HTMLElement>('.top')!.offsetHeight + 12) / innerHeight);

export const scene = new Scene(document.querySelector<HTMLCanvasElement>('[data-scene]')!);
