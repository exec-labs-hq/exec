import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const viewer = read('features/workspace/documents/pdf/PdfDocumentView.tsx');
const session = read('features/workspace/documents/pdf/hooks/usePdfDocumentSession.ts');
const viewport = read('features/workspace/documents/pdf/hooks/usePdfViewport.ts');
const search = read('features/workspace/documents/pdf/hooks/usePdfSearch.ts');
const pageSlot = read('features/workspace/documents/pdf/components/PdfPageSlot.tsx');
const lifecycle = read('features/workspace/documents/pdf/runtime/PdfSession.ts');
const pages = read('features/workspace/documents/pdf/runtime/session-pages.ts');
const runtime = read('features/workspace/documents/pdf/runtime/openPdf.ts');

test('the PDF viewer has a bounded final lifecycle owner', () => {
  for (const source of [viewer, session, viewport, search, pageSlot]) {
    assert.ok(source.split('\n').length < 200);
  }
  assert.match(session, /session\.adoptTask\(loadingTask\)/);
  assert.match(session, /session\.isCurrent\(generation\)/);
  assert.match(session, /void session\.destroy\(\)/);
});

test('the final PDF runtime owns session and capability work without reaching back into Console', () => {
  for (const source of [viewer, session, viewport, search, pageSlot, lifecycle, pages, runtime]) {
    assert.ok(!source.includes('console/'), 'final PDF source must not import the Console implementation');
    assert.ok(source.split('\n').length < 200);
  }
  assert.match(lifecycle, /for \(const task of this\.state\.renders\.values\(\)\) task\.cancel\(\)/);
  assert.match(lifecycle, /await this\.state\.loadingTask\?\.destroy\(\)/);
  assert.match(pages, /if \(!isCurrent\(state, generation\)\)/);
});

test('the final PDF viewer retains viewport, search, and accessible page contracts', () => {
  assert.match(viewport, /new ResizeObserver/);
  assert.match(viewport, /pageWindow\(visible, pageCount\)/);
  assert.match(viewport, /session\.trimTo\(window_\)/);
  assert.match(viewport, /holder\.offsetTop/);
  assert.match(search, /findInPage\(page\.text, query, pageNumber\)/);
  assert.match(search, /useEffect\(\(\) => clearHighlights, \[\]\)/);
  assert.match(viewer, /role="document"/);
  assert.match(viewer, /event\.key === 'f' && \(event\.metaKey \|\| event\.ctrlKey\)/);
  assert.match(pageSlot, /width=\{0\}/);
  assert.match(pageSlot, /aria-label=\{`Page \$\{pageNumber\}`\}/);
});
