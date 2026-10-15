import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { HarnessThreadLiveTail } from '../HarnessThreadTimeline.js';
import { ThreadReasoning } from '../ThreadReasoning.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const tail = (itemId: string, text: string, reasoning?: true) => ({
  conversationId: 'c', execTurnId: 'turn-1', itemId, baselineAssistantSequence: 0, text,
  bytes: text.length, ...(reasoning ? { reasoning } : {}),
});

test('live reasoning streams open as Thinking, apart from the answer', async () => {
  await act(async () => root.render(
    <HarnessThreadLiveTail tails={[tail('rs-1', 'Reading the file', true), tail('msg-1', 'All done')]} />,
  ));

  const details = host.querySelector('details');
  expect(details?.open).toBe(true);
  expect(details?.querySelector('summary')?.textContent).toBe('Thinking');
  // Streaming Markdown reveals text progressively, exactly as live answers do.
  await vi.waitFor(() => expect(details?.textContent).toContain('Reading the file'));
  await vi.waitFor(() => expect(host.textContent).toContain('All done'));
  expect(details?.textContent).not.toContain('All done');
});

test('saved reasoning rests collapsed as Thought', async () => {
  await act(async () => root.render(<ThreadReasoning text="Reading the file" />));

  const details = host.querySelector('details');
  expect(details?.open).toBe(false);
  expect(details?.querySelector('summary')?.textContent).toBe('Thought');
});

test('a saved thought is not rendered until it is opened', async () => {
  await act(async () => root.render(<ThreadReasoning text="Reading the file" />));
  expect(host.textContent).not.toContain('Reading the file');

  const details = host.querySelector('details')!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  expect(host.textContent).toContain('Reading the file');
});
