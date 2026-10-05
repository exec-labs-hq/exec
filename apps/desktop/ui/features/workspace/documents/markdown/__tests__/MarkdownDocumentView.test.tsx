import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { MarkdownDocumentView } from '../MarkdownDocumentView.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('renders EmptyStateCard with dashed border when document is empty in preview mode', async () => {
  const tab: MarkdownWorkspaceTab = {
    id: 'tab_doc_1',
    kind: 'markdown',
    title: 'Notes.md',
    path: null,
    threadId: 'th_1',
    content: '',
    savedContent: '',
    metadata: null,
  };

  await act(async () => {
    root.render(
      <MarkdownDocumentView
        tab={tab}
        agentOwned={false}
        bottomInset={0}
        onChange={vi.fn()}
        onSave={vi.fn()}
      />,
    );
  });

  const previewBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Preview"]');
  await act(async () => {
    previewBtn?.click();
  });

  expect(host.textContent).toContain('This document is empty');
  expect(host.textContent).toContain('Choose Edit to write it, or ask an agent below.');
  expect(host.querySelector('.border-dashed')).not.toBeNull();
});
