import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import type { OutputWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { OutputView } from '../OutputView.js';

const tab: OutputWorkspaceTab = { id: 'result', kind: 'output', title: 'Output', blockId: 'output',
  conversationId: 'chat', body: '', artifactId: null, mediaType: 'text/plain', byteCount: null, language: 'plaintext' };

test('read-only output lines have no hover wash while Copy keeps its feedback', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<OutputView tab={{ ...tab, body: 'first line\nsecond line' }} bottomInset={0} />));
    const highlighted = [...host.querySelectorAll('.interactive-surface')];
    expect(highlighted.map((element) => element.getAttribute('aria-label'))).toEqual(['Copy content']);
    expect(host.textContent).toContain('first line');
    expect(host.textContent).toContain('second line');
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([
  ['', 'This output is empty.'],
  [Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join('\n') + '\n', '14 lines'],
])('full output handles empty and trailing-newline results (%s)', async (body, expected) => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(OutputView, { tab: { ...tab, body }, bottomInset: 0 })));
    expect(host.textContent).toContain(expected);
    expect(host.textContent).not.toContain('15 lines');
  } finally {
    await act(async () => root.unmount());
  }
});
