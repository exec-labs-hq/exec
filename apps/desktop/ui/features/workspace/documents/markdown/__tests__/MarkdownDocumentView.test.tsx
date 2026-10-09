import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { EMPTY_TURN_ACTIVITY } from '../../../../conversations/transcript/agent-turn/public.js';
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

test('an empty document fills the surface and its Edit button opens the writing canvas', async () => {
  const tab: MarkdownWorkspaceTab = {
    id: 'tab_doc_2', kind: 'markdown', title: 'Notes.md', path: null, threadId: 'th_1', content: '', savedContent: '', metadata: null,
  };
  await act(async () => {
    root.render(<MarkdownDocumentView tab={tab} agentOwned={false} bottomInset={0} onChange={vi.fn()} onSave={vi.fn()} />);
  });
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Preview"]')?.click(); });
  const card = host.querySelector<HTMLElement>('.border-dashed')!;
  expect(card.className).toContain('flex-1');
  expect(card.parentElement!.className).toContain('min-h-full');
  const edit = card.querySelector('button')!;
  expect(edit.textContent).toBe('Edit');
  await act(async () => { edit.click(); });
  expect(host.textContent).not.toContain('This document is empty');
  expect(host.querySelector('button[aria-label="Preview"]')).not.toBeNull();
});

test('a background completion selects preview without duplicating the composer outcome', async () => {
  const tab: MarkdownWorkspaceTab = {
    id: 'doc', kind: 'markdown', title: 'Essay.md', path: null,
    threadId: 'thread', content: '', savedContent: '', metadata: null,
  };
  const props = { tab, agentOwned: false, bottomInset: 0, onChange: vi.fn(), onSave: vi.fn() };
  await act(async () => root.render(<MarkdownDocumentView {...props} />));
  expect(host.querySelector('button[aria-label="Preview"]')).not.toBeNull();
  const content = '# AI agents\n\nAgents can plan and act.';
  await act(async () => root.render(<MarkdownDocumentView {...props}
    tab={{ ...tab, content, savedContent: content }}
    result={{
      tabId: 'doc', threadId: 'thread', documentTitle: 'Essay.md', status: 'completed',
      message: 'Created “AI agents”.', completedAt: 100, activities: EMPTY_TURN_ACTIVITY,
      request: { tabId: 'doc', instruction: 'Write an essay', harnessId: 'codex', modelId: 'gpt-6.1-sol', agentLabel: 'Codex' },
    }}
  />));
  expect(host.querySelector('[aria-label="Document outcome"]')).toBeNull();
  expect(host.querySelector('h1')?.textContent).toBe('AI agents');
  expect(host.querySelector('button[aria-label="Edit"]')).not.toBeNull();
  for (const [emitted] of props.onChange.mock.calls) expect(emitted).toBe(content);
});
