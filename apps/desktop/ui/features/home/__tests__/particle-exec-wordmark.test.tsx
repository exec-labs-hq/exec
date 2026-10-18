import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExecWordmark } from '../../../components/ExecWordmark.js';
import { ParticleExecWordmark } from '../components/ParticleExecWordmark.js';
import { wordmarkCells } from '../model/execWordmarkGrid.js';
import {
  applyShockwave,
  createWordmarkParticles,
  isReducedMotionActive,
  stepParticles,
} from '../model/execWordmarkParticles.js';

describe('Particle Wordmark Model', () => {
  it('creates particles for every inked wordmark cell', () => {
    const cells = wordmarkCells();
    const width = 73;
    const height = 18;
    const particles = createWordmarkParticles(width, height);

    expect(particles).toHaveLength(cells.length);
    expect(particles.length).toBeGreaterThan(300);

    for (const d of particles) {
      expect(d.x).toBe(d.hx);
      expect(d.y).toBe(d.hy);
      expect(d.vx).toBe(0);
      expect(d.vy).toBe(0);
      expect(d.hx).toBeGreaterThan(0);
      expect(d.hx).toBeLessThan(width);
      expect(d.hy).toBeGreaterThan(0);
      expect(d.hy).toBeLessThan(height);
    }
  });

  it('particles remain stationary when no pointer interacts', () => {
    const particles = createWordmarkParticles(73, 18);
    const busy = stepParticles({
      particles,
      pointer: null,
      reach: 20,
      force: 60,
      dt: 1,
    });

    expect(busy).toBe(false);
    for (const d of particles) {
      expect(d.x).toBe(d.hx);
      expect(d.y).toBe(d.hy);
      expect(d.vx).toBe(0);
      expect(d.vy).toBe(0);
    }
  });

  it('pointer pushes nearby particles away and induces velocity', () => {
    const width = 100;
    const height = 25;
    const particles = createWordmarkParticles(width, height);

    const pointer = { x: 50, y: 12.5 };
    const busy = stepParticles({
      particles,
      pointer,
      reach: 30,
      force: 80,
      dt: 1,
    });

    expect(busy).toBe(true);

    const nearby = particles.filter(
      (d) => Math.hypot(d.hx - pointer.x, d.hy - pointer.y) < 25,
    );
    expect(nearby.length).toBeGreaterThan(0);

    for (const d of nearby) {
      const dx = d.hx - pointer.x;
      const dy = d.hy - pointer.y;
      if (Math.hypot(dx, dy) > 0.1) {
        expect(d.vx * dx + d.vy * dy).toBeGreaterThan(0);
      }
    }
  });

  it('shockwave scatters particles radially and they settle back home', () => {
    const width = 80;
    const height = 20;
    const particles = createWordmarkParticles(width, height);

    const origin = { x: 40, y: 10 };
    applyShockwave(particles, origin, 35, 1.0);

    const moving = particles.filter(
      (d) => Math.hypot(d.vx, d.vy) > 0.01,
    );
    expect(moving.length).toBeGreaterThan(50);

    // Run simulation loop until all particles snap home
    let steps = 0;
    let busy = true;
    while (busy && steps < 300) {
      steps++;
      busy = stepParticles({
        particles,
        pointer: null,
        reach: 20,
        force: 60,
        dt: 1,
      });
    }

    expect(busy).toBe(false);
    expect(steps).toBeLessThan(150);

    for (const d of particles) {
      expect(d.x).toBe(d.hx);
      expect(d.y).toBe(d.hy);
      expect(d.vx).toBe(0);
      expect(d.vy).toBe(0);
    }
  });

  it('safely detects reduced motion preference in node environment', () => {
    expect(typeof isReducedMotionActive()).toBe('boolean');
  });
});

describe('Particle Wordmark Components', () => {
  it('renders canvas with correct accessibility and dimensions', () => {
    const markup = renderToStaticMarkup(<ParticleExecWordmark />);
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Exec"');
    expect(markup).toContain('<canvas');
    expect(markup).toContain('h-7 w-20');
  });

  it('ExecWordmark renders particle canvas by default', () => {
    const markup = renderToStaticMarkup(<ExecWordmark />);
    expect(markup).toContain('<canvas');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Exec"');
  });

  it('ExecWordmark renders svg when variant="svg"', () => {
    const markup = renderToStaticMarkup(<ExecWordmark variant="svg" />);
    expect(markup).toContain('<svg');
    expect(markup).toContain('exec-wordmark-letter');
  });
});
