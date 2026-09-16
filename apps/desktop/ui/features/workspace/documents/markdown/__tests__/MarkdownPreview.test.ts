import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const preview = read('../MarkdownPreview.tsx');
const renderer = read('../components/MarkdownRenderer.tsx');

test('final Markdown preview retains outline, reduced-motion, and scroll cleanup contracts', () => {
  expect(preview).toContain('CSS.escape(address)');
  expect(preview).toContain("prefers-reduced-motion: reduce");
  expect(preview).toContain("scroller.removeEventListener('scroll', onScroll);");
  expect(preview).toContain('window.cancelAnimationFrame(frame);');
});

test('final renderer preserves safe link opening and text fallback for unrecognised input', () => {
  expect(renderer).toContain('void openExternalUrl(href);');
  expect(renderer).toContain('return node.firstChild ? this.inline(node) : this.text(node.from, node.to);');
  expect(renderer).toContain("case 'Comment': return null;");
});
