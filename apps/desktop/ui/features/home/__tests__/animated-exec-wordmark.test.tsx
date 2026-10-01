import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { AnimatedExecWordmark } from '../components/AnimatedExecWordmark.js';
import { CHUNK, MAX_DISSOLVE_DELAY, dissolveChunks } from '../model/execWordmarkDissolve.js';
import {
  GLYPH_WIDTH,
  WORDMARK_COLUMNS,
  WORDMARK_GLYPHS,
  WORDMARK_ROWS,
  wordmarkCells,
} from '../model/execWordmarkGrid.js';

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../components/AnimatedExecWordmark.css'), 'utf8');

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('}', start));
}

test('wordmark glyphs share one grid', () => {
  expect(WORDMARK_COLUMNS).toBe(54);
  for (const glyph of WORDMARK_GLYPHS) {
    expect(glyph).toHaveLength(WORDMARK_ROWS);
    for (const row of glyph) expect(row).toHaveLength(GLYPH_WIDTH);
  }
});

test('cells stay inside the grid and know their letter', () => {
  const cells = wordmarkCells();
  expect(cells.length).toBeGreaterThan(300);
  for (const { x, y, letter, jitter } of cells) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(WORDMARK_COLUMNS);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(WORDMARK_ROWS);
    expect(letter).toBe(Math.floor(x / 14));
    expect(jitter).toBeLessThan(7);
  }
});

test('animated wordmark keeps the static footprint and accessible name', () => {
  const markup = renderToStaticMarkup(<AnimatedExecWordmark />);
  expect(markup).toContain('h-7 w-20');
  expect(markup).toContain('width="73"');
  expect(markup).toContain('role="img"');
  expect(markup).toContain('aria-label="Exec"');
  expect(markup.match(/exec-wordmark-cell/g)).toHaveLength(wordmarkCells().length);
  expect(markup.match(/exec-wordmark-letter/g)).toHaveLength(WORDMARK_GLYPHS.length);
  expect(markup.match(/exec-wordmark-hit/g)).toHaveLength(WORDMARK_GLYPHS.length);
  expect(markup.match(/exec-wordmark-chunk/g)).toHaveLength(WORDMARK_GLYPHS.reduce((sum, _, letter) => sum + letterChunks(letter).length, 0));
});

const letterChunks = (letter: number) => dissolveChunks(wordmarkCells().filter((cell) => cell.letter === letter));
const allChunks = () => WORDMARK_GLYPHS.flatMap((_, letter) => letterChunks(letter));

test('each letter breaks into 2x2 chunks that cover every pixel exactly once', () => {
  const covered = allChunks().flatMap((chunk) => chunk.cells.map((cell) => `${cell.x}:${cell.y}`));
  expect(new Set(covered).size).toBe(wordmarkCells().length);
  expect(covered).toHaveLength(wordmarkCells().length);
  for (const chunk of allChunks()) {
    expect(chunk.cells.length).toBeLessThanOrEqual(CHUNK * CHUNK);
    expect(new Set(chunk.cells.map((cell) => cell.letter)).size).toBe(1);
  }
});

test('a letter bursts from its middle outward, fast, and returns on the mirrored schedule', () => {
  const middle = (chunk: ReturnType<typeof letterChunks>[number]) => chunk.cells.some((cell) => cell.y >= 5 && cell.y <= 7);
  const edge = (chunk: ReturnType<typeof letterChunks>[number]) => chunk.cells.every((cell) => cell.y <= 1 || cell.y >= 11);
  const average = (list: ReturnType<typeof letterChunks>) => list.reduce((sum, chunk) => sum + chunk.dissolveDelay, 0) / list.length;
  const chunks = letterChunks(0);
  expect(average(chunks.filter(middle))).toBeLessThan(average(chunks.filter(edge)));
  expect(MAX_DISSOLVE_DELAY).toBeLessThanOrEqual(260);
  for (const chunk of allChunks()) {
    expect(chunk.dissolveDelay).toBeGreaterThanOrEqual(0);
    expect(chunk.dissolveDelay + chunk.returnDelay).toBe(MAX_DISSOLVE_DELAY);
    expect(Math.hypot(chunk.dx, chunk.dy)).toBeGreaterThan(1.5);
    expect(Math.hypot(chunk.dx, chunk.dy)).toBeLessThan(9);
  }
});

test('chunks fly away from their letter centre', () => {
  for (const chunk of allChunks()) {
    const letter = chunk.cells[0]!.letter;
    const x = chunk.cells.reduce((sum, cell) => sum + cell.x + 0.5, 0) / chunk.cells.length - (letter * 14 + 6);
    const y = chunk.cells.reduce((sum, cell) => sum + cell.y + 0.5, 0) / chunk.cells.length - WORDMARK_ROWS / 2;
    expect(x * chunk.dx + y * chunk.dy).toBeGreaterThanOrEqual(-0.5);
  }
});

test('hover motion lives on chunks, the intro on cells, so they never fight', () => {
  const cell = rule('.exec-wordmark-cell');
  expect(cell).toMatch(/exec-wordmark-cell-in[^,]*\bbackwards\b/);
  expect(cell).not.toContain('transition');
  const chunk = rule('.exec-wordmark-chunk');
  expect(chunk).toContain('var(--return-delay)');
  const hovered = rule('.exec-wordmark-chunk.is-scattered');
  expect(hovered).toContain('translate(var(--fly-x), var(--fly-y))');
  expect(hovered).toContain('var(--dissolve-delay)');
  expect(hovered).not.toContain('opacity');
});

test('idle wave never lowers per-pixel opacity (overlapping pixels would show grid lines)', () => {
  const start = css.indexOf('@keyframes exec-wordmark-wave');
  const wave = css.slice(start, css.indexOf('@keyframes', start + 1));
  expect(wave).toContain('fill:');
  expect(wave).not.toMatch(/opacity\s*:/);
});
