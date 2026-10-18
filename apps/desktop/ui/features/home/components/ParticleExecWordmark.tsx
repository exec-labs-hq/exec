import { useEffect, useRef } from 'react';
import { WORDMARK_COLUMNS } from '../model/execWordmarkGrid.js';
import {
  applyShockwave,
  clamp,
  createWordmarkParticles,
  isReducedMotionActive,
  stepParticles,
  type WordmarkParticle,
} from '../model/execWordmarkParticles.js';

export interface ParticleExecWordmarkProps {
  className?: string;
  width?: number;
  height?: number;
  reach?: number;
  force?: number;
}

const DEFAULT_WIDTH = 73;
const DEFAULT_HEIGHT = 17.6;
const DEFAULT_REACH = 22;
const DEFAULT_FORCE = 60;

/**
 * The Exec wordmark drawn as an elastic particle swarm on canvas.
 * - Rest: dots snap into the exact 54x13 pixel-grid wordmark cells.
 * - Move: pointer pushes dots elastically; they stretch along their velocity.
 * - Press: a shockwave scatters particles radially; they spring back home.
 * - Reduced motion: renders fixed static dots with zero animation overhead.
 */
export function ParticleExecWordmark({
  className = '',
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
  reach = DEFAULT_REACH,
  force = DEFAULT_FORCE,
}: ParticleExecWordmarkProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WordmarkParticle[]>([]);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef(0);
  const isStill = isReducedMotionActive();

  const draw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scale = canvas.width / width;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(canvas).color || 'currentColor';

    const cellW = width / WORDMARK_COLUMNS;
    const r = cellW * 0.62;

    ctx.beginPath();
    for (const d of particlesRef.current) {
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
  };

  const run = () => {
    if (rafRef.current) return;
    let prev = 0;
    const tick = (time: number) => {
      const dt = prev ? clamp((time - prev) / 16.67, 0, 2.5) : 1;
      prev = time;

      const busy = stepParticles({
        particles: particlesRef.current,
        pointer: pointerRef.current,
        reach,
        force,
        dt,
      });

      draw();
      rafRef.current = busy ? requestAnimationFrame(tick) : 0;
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  // Canvas DPI sizing and particle initialization
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    particlesRef.current = createWordmarkParticles(width, height);
    draw();
  }, [width, height]);

  // Redraw when theme changes
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const observer = new MutationObserver(() => draw());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Cleanup on unmount
  useEffect(() => () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const getCanvasPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const kx = rect.width / width;
    const ky = rect.height / height;
    return {
      x: (e.clientX - rect.left) / kx,
      y: (e.clientY - rect.top) / ky,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isStill) return;
    pointerRef.current = getCanvasPointer(e);
    run();
  };

  const handlePointerLeave = () => {
    pointerRef.current = null;
    run();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isStill) return;
    const pos = getCanvasPointer(e);
    if (!pos) return;

    const shockRadius = Math.max(width * 0.45, 30);
    applyShockwave(particlesRef.current, pos, shockRadius, force / 100);
    draw();
    run();
  };

  return (
    <div
      className={`relative flex h-7 w-20 items-center justify-center ${className}`.trim()}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Exec"
        className="exec-wordmark text-foreground cursor-pointer select-none"
        style={{ width, height }}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
      />
    </div>
  );
}
