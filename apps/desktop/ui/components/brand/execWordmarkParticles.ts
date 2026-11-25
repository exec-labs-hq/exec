import { WORDMARK_COLUMNS, WORDMARK_ROWS, wordmarkCells } from './execWordmarkGrid.js';
export interface WordmarkParticle {
  hx: number;
  hy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v));

/** Checks for prefers-reduced-motion media query preference. */
export function isReducedMotionActive(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Generate home positions for every inked cell in the Exec wordmark. */
export function createWordmarkParticles(width: number, height: number): WordmarkParticle[] {
  const cells = wordmarkCells();
  const cellW = width / WORDMARK_COLUMNS;
  const cellH = height / WORDMARK_ROWS;

  return cells.map((cell) => {
    const hx = (cell.x + 0.5) * cellW;
    const hy = (cell.y + 0.5) * cellH;
    return { hx, hy, x: hx, y: hy, vx: 0, vy: 0 };
  });
}

export interface StepParticlesOptions {
  particles: WordmarkParticle[];
  pointer: { x: number; y: number } | null;
  reach: number;
  force: number;
  dt: number;
}

/**
 * Advances spring integration by `dt` frames. Returns true if particles are still moving.
 */
export function stepParticles({
  particles,
  pointer,
  reach,
  force,
  dt,
}: StepParticlesOptions): boolean {
  const R = clamp(reach, 10, 80);
  const S = (clamp(force, 0, 100) / 100) * 8;
  let busy = !!pointer;

  for (const d of particles) {
    if (pointer) {
      const dx = d.x - pointer.x;
      const dy = d.y - pointer.y;
      const dd = Math.hypot(dx, dy);
      if (dd < R && dd > 0.01) {
        const f = Math.pow(1 - dd / R, 2) * S;
        d.vx += (dx / dd) * f * dt;
        d.vy += (dy / dd) * f * dt;
      }
    }

    // Spring attraction to home + frame-rate independent exponential damping
    d.vx = (d.vx + (d.hx - d.x) * 0.06 * dt) * Math.pow(0.82, dt);
    d.vy = (d.vy + (d.hy - d.y) * 0.06 * dt) * Math.pow(0.82, dt);
    d.x += d.vx * dt;
    d.y += d.vy * dt;

    // Snap to resting state when near home and velocity is minimal
    if (Math.abs(d.hx - d.x) < 0.04 && Math.abs(d.hy - d.y) < 0.04 && Math.abs(d.vx) < 0.015 && Math.abs(d.vy) < 0.015) {
      d.x = d.hx; d.y = d.hy; d.vx = 0; d.vy = 0;
    } else {
      busy = true;
    }
  }

  return busy;
}

/** Applies an explosive radial impulse away from `origin` (e.g. pointer click). */
export function applyShockwave(particles: WordmarkParticle[], origin: { x: number; y: number }, shockRadius: number, forceFactor = 1.0): void {
  const S = 0.5 + clamp(forceFactor, 0, 1) * 1.5;
  for (const d of particles) {
    const dx = d.x - origin.x;
    const dy = d.y - origin.y;
    const dd = Math.hypot(dx, dy);
    if (dd > shockRadius || dd < 0.01) continue;
    const f = (1 - dd / shockRadius) * 18 * S;
    d.vx += (dx / dd) * f;
    d.vy += (dy / dd) * f;
  }
}

export function drawWordmarkParticles(
  canvas: HTMLCanvasElement,
  particles: readonly WordmarkParticle[],
  width: number,
  height: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = canvas.width / width;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = getComputedStyle(canvas).color || 'currentColor';
  const r = (width / WORDMARK_COLUMNS) * 0.62;
  ctx.beginPath();
  for (const d of particles) {
    const sp = Math.hypot(d.vx, d.vy);
    if (sp < 0.2) {
      ctx.moveTo(d.x + r, d.y);
      ctx.arc(d.x, d.y, r, 0, Math.PI * 2);
    } else {
      const s = Math.min(2.8, 1 + sp * 0.15);
      const rot = Math.atan2(d.vy, d.vx);
      ctx.moveTo(d.x + Math.cos(rot) * r * s, d.y + Math.sin(rot) * r * s);
      ctx.ellipse(d.x, d.y, r * s, r / Math.sqrt(s), rot, 0, Math.PI * 2);
    }
  }
  ctx.fill();
}
