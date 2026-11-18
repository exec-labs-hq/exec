import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { EMPTY_TURN_ACTIVITY } from '../../../../conversations/transcript/agent-turn/public.js';
import { MarkdownDocumentView } from '../MarkdownDocumentView.js';

let host: HTMLDivElement;
let root: Root;

async function flushLazy(): Promise<void> {
  await act(async () => {
    await Promise.all([
      import('../components/MarkdownSourceCanvas.js'),
      import('../components/MarkdownDiagramImpl.js'),
      import('../components/MarkdownMathImpl.js'),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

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

test('renders interactive Pele diagram canvas controls and respects agentOwned read-only state', async () => {
  const content = '# System Flow\n\n```mermaid\nflowchart LR\n  A[Client] --> B[Server]\n```\n';
  const tab: MarkdownWorkspaceTab = {
    id: 'doc_diagram',
    kind: 'markdown',
    title: 'Flow.md',
    path: '/worktree/Flow.md',
    threadId: 'thread',
    content,
    savedContent: content,
    metadata: null,
  };
  const onChange = vi.fn();
  await act(async () => {
    root.render(
      <MarkdownDocumentView
        tab={tab}
        agentOwned={false}
        bottomInset={0}
        onChange={onChange}
        onSave={vi.fn()}
      />,
    );
  });
  expect(host.querySelector('figure[aria-busy="true"]')).not.toBeNull();
  await flushLazy();

  const canvas = host.querySelector<HTMLElement>('.cm-mermaid-canvas');
  expect(canvas).not.toBeNull();
  expect(canvas?.querySelector('svg.pele-flowchart')).not.toBeNull();
  expect(canvas?.querySelector('button[aria-label="Edit code"]')).not.toBeNull();
  expect(canvas?.querySelector('button[aria-label="Open in fullscreen"]')).not.toBeNull();
  expect(canvas?.querySelector('button[aria-label="Reset zoom and pan"]')).not.toBeNull();
  expect(canvas?.querySelector('button[aria-label="Zoom in"]')).not.toBeNull();
  expect(canvas?.querySelector('button[aria-label="Zoom out"]')).not.toBeNull();

  await act(async () => {
    canvas?.querySelector<HTMLButtonElement>('button[aria-label="Edit code"]')?.click();
  });
  expect(canvas?.classList.contains('is-editing')).toBe(true);
  expect(canvas?.querySelector('button[aria-label="Preview"]')?.getAttribute('aria-pressed')).toBe('true');

  // While an agent turn owns the document, inline diagram editing is disabled.
  await act(async () => {
    root.render(
      <MarkdownDocumentView
        tab={tab}
        agentOwned={true}
        bottomInset={0}
        onChange={onChange}
        onSave={vi.fn()}
      />,
    );
  });
  expect(host.querySelector('.cm-mermaid-canvas button[aria-label="Edit code"]')).toBeNull();
});

test('publishes inline diagram edits synchronously before mode switch and preserves tilde fences', async () => {
  const content = '# Tilde Flow\n\n~~~mermaid\nflowchart LR\n  A[Client] --> B[Server]\n~~~\n';
  const tab: MarkdownWorkspaceTab = {
    id: 'doc_tilde',
    kind: 'markdown',
    title: 'Tilde.md',
    path: '/worktree/Tilde.md',
    threadId: 'thread',
    content,
    savedContent: content,
    metadata: null,
  };
  const onChange = vi.fn();
  await act(async () => {
    root.render(
      <MarkdownDocumentView
        tab={tab}
        agentOwned={false}
        bottomInset={0}
        onChange={onChange}
        onSave={vi.fn()}
      />,
    );
  });
  await flushLazy();

  const canvas = host.querySelector<HTMLElement>('.cm-mermaid-canvas')!;
  await act(async () => {
    canvas.querySelector<HTMLButtonElement>('button[aria-label="Edit code"]')?.click();
  });

  const cmContent = canvas.querySelector<HTMLElement>('.cm-mermaid-canvas-editor .cm-content')!;
  const view = EditorView.findFromDOM(cmContent)!;
  expect(view).not.toBeNull();

  await act(async () => {
    const doc = view.state.doc.toString();
    const at = doc.indexOf('B[Server]');
    view.dispatch({
      changes: { from: at, to: at + 'B[Server]'.length, insert: 'B[Edge]' },
    });
    // Immediately switch to the document-level Edit mode in the same tick (0ms).
    host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')?.click();
  });

  expect(onChange).toHaveBeenCalledWith(
    '# Tilde Flow\n\n~~~mermaid\nflowchart LR\n  A[Client] --> B[Edge]\n~~~\n',
  );
});

test('renders mathematical formulas, chemical equations, and Monaco code preview in MarkdownDocumentView', async () => {
  const content = [
    '# Scientific & Code Notebook',
    '',
    'Euler identity: $e^{i\\pi} + 1 = 0$ and photosynthesis $\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}$.',
    '',
    '$$',
    '\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}',
    '$$',
    '',
    '```chem',
    '2H2 + O2 -> 2H2O',
    '```',
    '',
    '```ts',
    'export const speedOfLight = 299_792_458;',
    '```',
    '',
  ].join('\n');

  const tab: MarkdownWorkspaceTab = {
    id: 'tab_doc_math',
    kind: 'markdown',
    title: 'Notebook.md',
    path: '/repo/Notebook.md',
    threadId: 'th_1',
    content,
    savedContent: content,
    metadata: null,
  };

  await act(async () => {
    root.render(
      <MarkdownDocumentView
        tab={tab}
        agentOwned={false}
        bottomInset={0}
        onChange={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
      />,
    );
  });

  // Flush lazy math/codeblock boundaries so MarkdownDocumentView upgrades to KaTeX and preview cards.
  await flushLazy();

  const inlineMaths = host.querySelectorAll('.exec-doc-math-inline .katex');
  expect(inlineMaths.length).toBe(2);

  const blockMaths = host.querySelectorAll('.exec-doc-math-block .katex');
  expect(blockMaths.length).toBe(2);

  const codeblock = host.querySelector<HTMLElement>('.exec-doc-codeblock');
  expect(codeblock).not.toBeNull();
  expect(codeblock?.dataset.language).toBe('typescript');
  expect(codeblock?.querySelector('.exec-doc-codeblock-lang')?.textContent).toBe('TypeScript');
  expect(codeblock?.querySelector('button[aria-label="Copy code"]')?.textContent).toBe('Copy');
});
