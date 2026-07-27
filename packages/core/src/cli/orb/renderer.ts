import type { ExecState } from '../../protocol/client.js';
import { NO_COLOR } from '../shared/theme.js';

const RAMP = ' .:-=+*#%@';
const ASPECT = 0.5;

export interface OrbCell {
  ch: string;
  lum: number;
}

type RenderState = ExecState;

interface Theme {
  h0: number;
  h1: number;
  sat: number;
}

const THEMES: Record<RenderState, Theme> = {
  idle: { h0: 250, h1: 230, sat: 0.35 },
  locked: { h0: 45, h1: 185, sat: 0.82 },
  listening: { h0: 265, h1: 190, sat: 0.85 },
  thinking: { h0: 280, h1: 210, sat: 0.75 },
  acting: { h0: 280, h1: 210, sat: 0.78 },
  narrating: { h0: 285, h1: 330, sat: 0.8 },
  awaiting: { h0: 40, h1: 40, sat: 0.85 },
  error: { h0: 0, h1: 0, sat: 0.85 },
};

export function stateAmp(state: ExecState, t: number, externalAmp?: number): number {
  if (externalAmp !== undefined) return clamp01(externalAmp);
  switch (state) {
    case 'idle':
      return 0.08 + 0.04 * Math.sin(t * 1.2);
    case 'locked':
      return 0.18 + 0.08 * Math.sin(t * 1.8);
    case 'listening':
      return 0;
    case 'thinking':
    case 'acting':
      return 0.38 + 0.16 * Math.sin(t * 3.0);
    case 'narrating':
      return 0.28 + 0.18 * Math.sin(t * 5.2);
    case 'awaiting':
      return 0.22 + 0.12 * Math.sin(t * 1.5);
    case 'error':
      return 0.5 * Math.max(0, Math.sin(t * 12));
  }
}

export function stateSwirl(state: ExecState): number {
  switch (state) {
    case 'thinking':
    case 'acting':
      return 1.15;
    case 'locked':
      return 0.35;
    case 'listening':
    case 'narrating':
      return 0.55;
    case 'awaiting':
      return 0.08;
    case 'error':
      return 1.8;
    case 'idle':
      return 0.22;
  }
}

export function renderOrb(
  cols: number,
  rows: number,
  t: number,
  amp: number,
  swirl: number,
): OrbCell[][] {
  const safeCols = Math.max(1, Math.floor(cols));
  const safeRows = Math.max(1, Math.floor(rows));
  const grid: OrbCell[][] = Array.from({ length: safeRows }, () =>
    Array.from({ length: safeCols }, () => ({ ch: ' ', lum: 0 })),
  );

  const cx = safeCols / 2;
  const cy = safeRows / 2;
  const baseR = Math.min(safeCols * ASPECT, safeRows) * 0.48;
  const radius = baseR * (0.86 + 0.24 * clamp01(amp));

  const lx = Math.cos(t * 0.7);
  const ly = 0.38;
  const lz = -1;
  const ll = Math.hypot(lx, ly, lz);
  const light: [number, number, number] = [lx / ll, ly / ll, lz / ll];
  const ay = t * 0.62;
  const ax = 0.42 * Math.sin(t * 0.22);
  const cosY = Math.cos(ay);
  const sinY = Math.sin(ay);
  const cosX = Math.cos(ax);
  const sinX = Math.sin(ax);

  for (let sy = 0; sy < safeRows; sy++) {
    const y = (cy - sy) / radius;
    for (let sx = 0; sx < safeCols; sx++) {
      const x = ((sx - cx) * ASPECT) / radius;
      const edge = 1 + amp * 0.08 * organicNoise(x * 2.4, y * 2.4, t * swirl);
      const x0 = x / edge;
      const y0 = y / edge;
      const r2 = x0 * x0 + y0 * y0;
      if (r2 > 1) continue;

      let nx = x0;
      let ny = y0;
      let nz = Math.sqrt(1 - r2);

      const xz = nx * cosY - nz * sinY;
      nz = nx * sinY + nz * cosY;
      nx = xz;

      const yz = ny * cosX - nz * sinX;
      nz = ny * sinX + nz * cosX;
      ny = yz;

      const diffuse = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]);
      const core = Math.pow(Math.max(0, nz), 0.35) * 0.18;
      const ripple = amp * 0.16 * organicNoise(nx * 3.2 + t * 0.4, ny * 3.2, nz * 3.2 + t * swirl);
      const lum = clamp01(0.1 + diffuse * 0.82 + core + ripple);
      const rampIndex = Math.min(RAMP.length - 1, Math.floor(lum * (RAMP.length - 1)));
      grid[sy][sx] = { ch: RAMP[rampIndex] ?? '@', lum };
    }
  }

  return grid;
}

export function colorize(grid: OrbCell[][], state: ExecState, t: number): string {
  const visibleGrid = trimEmptyRows(grid);
  if (NO_COLOR) {
    return visibleGrid.map((row) => row.map((cell) => cell.ch).join('')).join('\n');
  }

  const theme = THEMES[state];
  const hueShift = state === 'thinking' || state === 'acting' ? (t * 44) % 360 : 0;
  const lines: string[] = [];

  for (const row of visibleGrid) {
    let line = '';
    let prevCode = '';
    for (const cell of row) {
      if (cell.ch === ' ') {
        line += ' ';
        continue;
      }
      const hue = (theme.h0 + (theme.h1 - theme.h0) * cell.lum + hueShift + 360) % 360;
      const light = 0.16 + 0.64 * cell.lum;
      const [r, g, b] = hsl(hue, theme.sat, light);
      const code = `\x1b[38;2;${r};${g};${b}m`;
      if (code !== prevCode) {
        line += code;
        prevCode = code;
      }
      line += cell.ch;
    }
    lines.push(`${line}\x1b[0m`);
  }

  return lines.join('\n');
}

function trimEmptyRows(grid: OrbCell[][]): OrbCell[][] {
  let top = 0;
  let bottom = grid.length - 1;

  while (top <= bottom && isEmptyRow(grid[top])) top++;
  while (bottom >= top && isEmptyRow(grid[bottom])) bottom--;

  return top <= bottom ? grid.slice(top, bottom + 1) : grid;
}

function isEmptyRow(row: OrbCell[] | undefined): boolean {
  return !row || row.every((cell) => cell.ch === ' ');
}

function organicNoise(x: number, y: number, z: number): number {
  const a = hashNoise(x, y, z);
  const b = 0.5 * hashNoise(x * 1.8 + 7.1, y * 1.8 - 3.4, z * 1.8 + 1.7);
  return (a + b) / 1.5;
}

function hashNoise(x: number, y: number, z: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43_758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const hue = h / 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue * 12) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c);
  };
  return [f(0), f(8), f(4)];
}
