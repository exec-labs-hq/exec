import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { BOT_COLOR_IDS, BOT_SHAPE_IDS } from '../../entities/harness/model/personal-appearance.js';
import { BotAvatar } from '../BotAvatar.js';
import { BOT_SHAPE_PATHS } from '../bot-shapes.js';

type Point = readonly [number, number];

function samplePath(d: string): Point[] {
  const points: Point[] = [];
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  for (const match of d.matchAll(/([MHVLACZ])([^MHVLACZ]*)/g)) {
    const cmd = match[1]!;
    const n = (match[2]!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (cmd === 'M') { x = sx = n[0]!; y = sy = n[1]!; points.push([x, y]); }
    else if (cmd === 'H') { x = n[0]!; points.push([x, y]); }
    else if (cmd === 'V') { y = n[0]!; points.push([x, y]); }
    else if (cmd === 'L') { x = n[0]!; y = n[1]!; points.push([x, y]); }
    else if (cmd === 'Z') { x = sx; y = sy; points.push([x, y]); }
    else if (cmd === 'A') {
      const [r, , , , sweep, x2, y2] = n as [number, number, number, number, number, number, number];
      const dx = x2 - x;
      const dy = y2 - y;
      const chord = Math.hypot(dx, dy);
      const h = Math.sqrt(Math.max(0, r * r - (chord * chord) / 4));
      const sign = sweep ? 1 : -1;
      const cx = (x + x2) / 2 + (sign * h * -dy) / chord;
      const cy = (y + y2) / 2 + (sign * h * dx) / chord;
      const a1 = Math.atan2(y - cy, x - cx);
      let da = Math.atan2(y2 - cy, x2 - cx) - a1;
      if (sweep && da <= 0) da += Math.PI * 2;
      if (!sweep && da >= 0) da -= Math.PI * 2;
      for (let i = 1; i <= 24; i++) points.push([cx + r * Math.cos(a1 + (da * i) / 24), cy + r * Math.sin(a1 + (da * i) / 24)]);
      x = x2; y = y2;
    } else if (cmd === 'C') {
      const [x1, y1, x2, y2, x3, y3] = n as [number, number, number, number, number, number];
      for (let i = 1; i <= 24; i++) {
        const t = i / 24;
        const u = 1 - t;
        points.push([
          u ** 3 * x + 3 * u ** 2 * t * x1 + 3 * u * t ** 2 * x2 + t ** 3 * x3,
          u ** 3 * y + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * y3,
        ]);
      }
      x = x3; y = y3;
    }
  }
  return points;
}

function insidePolygon([px, py]: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(offset => {
    const srgb = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('keeps the original Baymax eye geometry and uses tokens only', () => {
  const html = renderToStaticMarkup(<BotAvatar preset="coral" />);
  expect(html).toContain('M9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z');
  expect(html).toContain('data-preset="coral"');
  expect(html).not.toMatch(/#[0-9a-f]{3,8}|rgb/i);
});

test('is decorative unless it is given a label', () => {
  expect(renderToStaticMarkup(<BotAvatar preset="teal" />)).toContain('aria-hidden="true"');
  const labelled = renderToStaticMarkup(<BotAvatar preset="teal" label="Research" />);
  expect(labelled).toContain('role="img"');
  expect(labelled).toContain('aria-label="Research"');
});

test('motion is opt-in and reuses independent eyes for the shared blink and wink sequence', () => {
  expect(renderToStaticMarkup(<BotAvatar preset="coral" />)).not.toContain('pill-loader-head');
  const moving = renderToStaticMarkup(<BotAvatar preset="coral" animated />);
  expect(moving).toContain('pill-loader-head');
  expect(moving).toContain('pill-loader-eyes');
  expect(moving).toContain('pill-loader-eye-left');
  expect(moving).toContain('pill-loader-eye-right');
  expect(moving).toContain('data-preset="coral"');
});

test('draws the chosen shape in the chosen color, clipping the lit facets to the outline', () => {
  const html = renderToStaticMarkup(<BotAvatar preset="shield-plum" />);
  expect(html).toContain('data-preset="shield-plum"');
  expect(html).toContain('data-shape="shield"');
  expect(html).toContain('data-color="plum"');
  expect(html).toContain('clip-path="url(#');
});

test('legacy and unknown presets keep their look or fall back to the standard face', () => {
  expect(renderToStaticMarkup(<BotAvatar preset="mint" />)).toContain('data-shape="gem" data-color="mint"');
  expect(renderToStaticMarkup(<BotAvatar preset="pill-neon" />)).toContain('data-preset="slate"');
  expect(renderToStaticMarkup(<BotAvatar />)).toContain('data-preset="slate"');
});

test('each avatar gets its own clip path so many can share a page', () => {
  const html = renderToStaticMarkup(<><BotAvatar preset="pill-blue" /><BotAvatar preset="pill-blue" /></>);
  const ids = [...html.matchAll(/<clipPath id="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(2);
});

test('every shell outline keeps the visor rim, glint, and detail inside', () => {
  const visorRim: Point[] = [];
  for (const [cx, cy, start] of [[12, 16, Math.PI], [20, 16, -Math.PI / 2], [20, 19, 0], [12, 19, Math.PI / 2]] as const) {
    for (let i = 0; i <= 16; i++) {
      const a = start + (Math.PI / 2) * (i / 16);
      visorRim.push([cx + 5.5 * Math.cos(a), cy + 5.5 * Math.sin(a)]);
    }
  }
  const glint: Point[] = [];
  for (const x of [9.65, 11, 14, 17, 18.35]) for (const y of [6.15, 6.5, 6.85]) glint.push([x, y]);
  const detail: Point[] = Array.from({ length: 16 }, (_, i) => [
    23 + 0.7 * Math.cos((Math.PI * 2 * i) / 16),
    7 + 0.7 * Math.sin((Math.PI * 2 * i) / 16),
  ]);
  const clipped: string[] = [];
  for (const shape of BOT_SHAPE_IDS) {
    const poly = samplePath(BOT_SHAPE_PATHS[shape]);
    if (!visorRim.every(p => insidePolygon(p, poly))) clipped.push(`${shape}:visor-rim`);
    if (!glint.every(p => insidePolygon(p, poly))) clipped.push(`${shape}:glint`);
    if (!detail.every(p => insidePolygon(p, poly))) clipped.push(`${shape}:detail`);
  }
  expect(clipped).toEqual([]);
});

test('every light-mode bot shell color meets 3:1 contrast against the visor', () => {
  const rel = '../../styles/index.css';
  const path = import.meta.url.startsWith('file:')
    ? fileURLToPath(new URL(rel, import.meta.url))
    : resolve(process.cwd(), new URL(rel, import.meta.url).pathname.replace(/^\//, ''));
  const css = readFileSync(path, 'utf8');
  const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  const lightBlock = css.match(/\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  const visor = rootBlock.match(/--bot-visor:\s*(#[0-9a-fA-F]{6});/)?.[1];
  expect(visor).toBe('#14242d');
  const lowContrast: string[] = [];
  for (const color of BOT_COLOR_IDS) {
    const hex = lightBlock.match(new RegExp(`--bot-${color}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
    expect(hex, `missing --bot-${color}`).toBeDefined();
    const ratio = contrastRatio(hex!, visor!);
    if (ratio < 3) lowContrast.push(`${color} (${hex}): ${ratio.toFixed(2)}:1`);
  }
  expect(lowContrast).toEqual([]);
});
