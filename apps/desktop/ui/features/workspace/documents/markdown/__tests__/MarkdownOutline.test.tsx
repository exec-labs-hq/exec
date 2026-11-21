import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { MarkdownDocumentView } from '../MarkdownDocumentView.js';
import { MarkdownOutline } from '../components/MarkdownOutline.js';
import { MarkdownWideLayoutContext } from '../wideLayout.js';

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
});

const heading = (address: string, level: number, text: string) => ({ address, level, text, from: 0 });

test('lists the headings, marks the reader\'s place and scrolls to a chosen one', async () => {
  const onSelect = vi.fn();
  await act(async () => {
    root.render(
      <MarkdownOutline
        headings={[heading('s1', 1, 'Intro'), heading('s1/s1', 2, 'Setup'), heading('s2', 1, 'Usage')]}
        activeAddress="s1/s1"
        onSelect={onSelect}
      />,
    );
  });
  const buttons = [...host.querySelectorAll('button')];
  expect(buttons.map((button) => button.textContent)).toEqual(['Intro', 'Setup', 'Usage']);
  expect(buttons.map((button) => button.getAttribute('aria-current'))).toEqual([null, 'location', null]);
  await act(async () => buttons[2]!.click());
  expect(onSelect).toHaveBeenCalledWith('s2');
});

test('a document with one heading or none has no outline', async () => {
  await act(async () => root.render(<MarkdownOutline headings={[heading('s1', 1, 'Only')]} activeAddress={null} onSelect={vi.fn()} />));
  expect(host.querySelector('nav')).toBeNull();
});

const tab: MarkdownWorkspaceTab = {
  id: 'doc', kind: 'markdown', title: 'Guide.md', path: '/a/Guide.md', threadId: 'th',
  content: '# Intro\n\ntext\n\n## Setup\n\nmore\n', savedContent: '# Intro\n\ntext\n\n## Setup\n\nmore\n', metadata: null,
};
const view = (
  <MarkdownDocumentView tab={tab} agentOwned={false} bottomInset={0} onChange={vi.fn()} onSave={vi.fn()} />
);

test('a document in its own window gets an outline; in the workspace it does not', async () => {
  await act(async () => root.render(<MarkdownWideLayoutContext.Provider value>{view}</MarkdownWideLayoutContext.Provider>));
  expect(host.querySelector('nav[aria-label="On this page"]')?.textContent).toContain('Setup');
  await act(async () => root.render(view));
  expect(host.querySelector('nav[aria-label="On this page"]')).toBeNull();
});
