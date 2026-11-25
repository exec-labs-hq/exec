import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const INDEX_CSS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../index.css');
const css = readFileSync(INDEX_CSS_PATH, 'utf8');

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function extractBlock(source: string, headerPattern: RegExp): Record<string, string> {
  const match = headerPattern.exec(source);
  if (!match) throw new Error(`Missing CSS block matching ${headerPattern}`);
  const openBrace = source.indexOf('{', match.index);
  let depth = 0;
  let endBrace = openBrace;
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        endBrace = i;
        break;
      }
    }
  }
  const body = source.slice(openBrace + 1, endBrace);
  const vars: Record<string, string> = {};
  const declRe = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
  let decl: RegExpExecArray | null;
  while ((decl = declRe.exec(body)) !== null) {
    vars[decl[1]!] = decl[2]!.trim().replace(/\s+/g, ' ');
  }
  return vars;
}

function parseColorLiteral(raw: string): Rgba {
  const hex = raw.match(/^#([0-9a-fA-F]{6})$/);
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgbSlash = raw.match(
    /^rgb\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?)(%?))?\s*\)$/,
  );
  if (rgbSlash) {
    const r = Number(rgbSlash[1]);
    const g = Number(rgbSlash[2]);
    const b = Number(rgbSlash[3]);
    const alphaRaw = rgbSlash[4];
    const alphaPct = rgbSlash[5] === '%';
    const a = alphaRaw === undefined ? 1 : alphaPct ? Number(alphaRaw) / 100 : Number(alphaRaw);
    return { r, g, b, a };
  }
  throw new Error(`Unsupported color literal: "${raw}"`);
}

function resolveColor(token: string, vars: Record<string, string>, seen = new Set<string>()): Rgba {
  if (seen.has(token)) throw new Error(`Circular CSS variable reference: ${token}`);
  const nextSeen = new Set(seen);
  nextSeen.add(token);
  const raw = vars[token];
  if (!raw) throw new Error(`Missing CSS variable: ${token}`);
  const varRef = raw.match(/^var\((--[a-zA-Z0-9-]+)\)$/);
  if (varRef) return resolveColor(varRef[1]!, vars, nextSeen);
  return parseColorLiteral(raw);
}

/** Standard source-over alpha compositing in sRGB byte space (matches CSS alpha compositing). */
function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const outA = fg.a + bg.a * (1 - fg.a);
  if (outA === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
    a: outA,
  };
}

function srgbChannelToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(color: Rgba): number {
  if (Math.abs(color.a - 1) > 1e-6) {
    throw new Error(`Cannot compute WCAG luminance on non-opaque color alpha=${color.a}`);
  }
  return (
    0.2126 * srgbChannelToLinear(color.r) +
    0.7152 * srgbChannelToLinear(color.g) +
    0.0722 * srgbChannelToLinear(color.b)
  );
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const opaqueFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const rootVars = extractBlock(css, /(?:^|\n):root\s*\{/);
const lightOverrides = extractBlock(css, /:root\[data-theme='light'\],\s*\[data-theme='light'\]\s*\{/);
const lightVars: Record<string, string> = { ...rootVars, ...lightOverrides };

const SURFACE_TOKENS = [
  '--background',
  '--canvas-floor',
  '--secondary',
  '--sidebar',
  '--home-card',
  '--card',
  '--brand-tile',
  '--floating-panel',
  '--home-card-hover',
  '--control',
  '--user-message',
] as const;

const TEXT_TOKENS = [
  '--foreground',
  '--muted-foreground',
  '--primary',
  '--destructive',
  '--listen',
  '--success',
  '--act',
] as const;

const FILLED_PAIRINGS = [
  ['--primary-foreground', '--primary'],
  ['--destructive-foreground', '--destructive'],
  ['--success-foreground', '--success'],
] as const;

const ANSI_COLOR_TOKENS = [
  '--terminal-ansi-red',
  '--terminal-ansi-green',
  '--terminal-ansi-yellow',
  '--terminal-ansi-blue',
  '--terminal-ansi-magenta',
  '--terminal-ansi-cyan',
  '--terminal-ansi-white',
  '--terminal-ansi-bright-black',
  '--terminal-ansi-bright-white',
] as const;

function buildSurfaces(vars: Record<string, string>): Array<{ name: string; color: Rgba }> {
  const base = SURFACE_TOKENS.map((name) => ({ name, color: resolveColor(name, vars) }));
  const accent = resolveColor('--accent', vars);
  const card = resolveColor('--card', vars);
  const sidebar = resolveColor('--sidebar', vars);
  return [
    ...base,
    { name: '--accent over --card', color: compositeOver(accent, card) },
    { name: '--accent over --sidebar', color: compositeOver(accent, sidebar) },
  ];
}

describe('Exec theme WCAG 2.1 AA contrast & token hygiene', () => {
  for (const [mode, vars] of [
    ['dark', rootVars],
    ['light', lightVars],
  ] as const) {
    test(`${mode} mode text and status tokens achieve >= 4.5:1 across all surfaces`, () => {
      const surfaces = buildSurfaces(vars);
      const failures: string[] = [];
      for (const token of TEXT_TOKENS) {
        const fg = resolveColor(token, vars);
        for (const surface of surfaces) {
          const ratio = contrastRatio(fg, surface.color);
          if (ratio < 4.5) {
            failures.push(`${mode} ${token} on ${surface.name}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }
      expect(failures).toEqual([]);
    });

    test(`${mode} mode filled button pairings achieve >= 4.5:1`, () => {
      const failures: string[] = [];
      for (const [fgToken, bgToken] of FILLED_PAIRINGS) {
        const fg = resolveColor(fgToken, vars);
        const bg = resolveColor(bgToken, vars);
        const ratio = contrastRatio(fg, bg);
        if (ratio < 4.5) {
          failures.push(`${mode} ${fgToken} on ${bgToken}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
        }
      }
      expect(failures).toEqual([]);
    });

    test(`${mode} mode terminal ANSI tokens remain legible on --background and --card`, () => {
      const backgrounds = [
        { name: '--background', color: resolveColor('--background', vars) },
        { name: '--card', color: resolveColor('--card', vars) },
      ];
      const failures: string[] = [];
      const ansiBlack = resolveColor('--terminal-ansi-black', vars);
      const bg = resolveColor('--background', vars);
      const blackRatio = contrastRatio(ansiBlack, bg);
      const minBlackRatio = mode === 'light' ? 4.5 : 1.5;
      if (blackRatio < minBlackRatio) {
        failures.push(
          `${mode} --terminal-ansi-black on --background: ${blackRatio.toFixed(2)}:1 (< ${minBlackRatio}:1)`,
        );
      }
      if (mode === 'dark' && Math.max(ansiBlack.b - ansiBlack.r, ansiBlack.b - ansiBlack.g) > 4) {
        failures.push(`dark --terminal-ansi-black has purple/blue cast: rgb(${ansiBlack.r}, ${ansiBlack.g}, ${ansiBlack.b})`);
      }

      for (const token of ANSI_COLOR_TOKENS) {
        const fg = resolveColor(token, vars);
        for (const surface of backgrounds) {
          const ratio = contrastRatio(fg, surface.color);
          if (ratio < 4.5) {
            failures.push(`${mode} ${token} on ${surface.name}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }
      expect(failures).toEqual([]);
    });

    test(`${mode} mode defines --composer-focus-border and removes dead --kanban-micro-foreground`, () => {
      expect(vars['--composer-focus-border']).toBeDefined();
      expect(vars['--kanban-micro-foreground']).toBeUndefined();
    });
  }
});
