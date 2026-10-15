import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { ToolPayloadSection } from '../ToolPayloadSection.js';

const output: HarnessContentBlock = {
  id: 'result', blockKey: 'output', ordinal: 0, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: '' }, metadata: null,
  complete: true, contentSha256: null, byteCount: null,
};

test.each(['Input', 'Output'] as const)('%s Show all actions preserve sentence case for counted and saved content', (title) => {
  for (const storage of [
    { kind: 'inline_text' as const, text: Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n') },
    { kind: 'artifact' as const, artifactId: 'saved' },
  ]) {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(createElement(ToolPayloadSection, {
      section: { title, blocks: [{ ...output, storage }] }, failed: false, onOpenOutput: () => {},
    }));
    const action = host.querySelector<HTMLButtonElement>(`[aria-label="Show all ${title.toLowerCase()}"]`);
    expect(action?.textContent).toBe(storage.kind === 'artifact' ? 'Show all' : 'Show all 14 lines');
    // type-hint transforms text to uppercase unless normal-case explicitly overrides it.
    expect(action?.classList.contains('normal-case')).toBe(true);
    expect(action?.classList.contains('tracking-normal')).toBe(true);
  }
});

test('an empty return has an explicit empty state and no blank full-output action', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolPayloadSection, {
    section: { title: 'Output', blocks: [output] }, failed: false, onOpenOutput: () => {},
  }));
  expect(host.textContent).toContain('No output content.');
  expect(host.querySelector('[aria-label="Show all output"]')).toBeNull();
});
