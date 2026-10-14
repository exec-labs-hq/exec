import { act, type ComponentProps, type MutableRefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { TranscriptViewport } from '../TranscriptViewport.js';

let host: HTMLDivElement;
let root: Root;
let scrollRef: MutableRefObject<HTMLDivElement | null>;

const callbacks = {
  onScroll: vi.fn(),
  onLoadOlder: vi.fn(),
  onJumpToLatest: vi.fn(),
  onStartNewChat: vi.fn(),
  onRetryPersistence: vi.fn(),
};

async function render(overrides: Partial<ComponentProps<typeof TranscriptViewport>> = {}): Promise<void> {
  await act(async () => {
    root.render(
      <TranscriptViewport
        scrollRef={scrollRef}
        onScroll={callbacks.onScroll}
        scrollPaddingBottom={48}
        error={null}
        initialLoading={false}
        hasTranscriptContent={false}
        isWorking={false}
        hasOlder={false}
        loadingOlder={false}
        onLoadOlder={callbacks.onLoadOlder}
        pendingItemCount={0}
        onJumpToLatest={callbacks.onJumpToLatest}
        transcriptContent={null}
        liveTailContent={null}
        hasIncompleteOutput={false}
        reconnecting={false}
        decisionError={null}
        {...overrides}
      />,
    );
    await Promise.resolve();
  });
}

function button(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((candidate) => candidate.textContent?.includes(text));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  scrollRef = { current: null };
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps scroll semantics, slots, paging anchor, jump, and recovery callbacks', async () => {
  await render({
    hasTranscriptContent: true,
    hasOlder: true,
    pendingItemCount: 2,
    transcriptContent: <p>Saved rows</p>,
    liveTailContent: <p>Live response</p>,
    hasIncompleteOutput: true,
    onStartNewChat: callbacks.onStartNewChat,
    onRetryPersistence: callbacks.onRetryPersistence,
    decisionError: 'Could not send your response. Try again.',
  });

  const scroller = host.querySelector<HTMLDivElement>('.thread-scroller');
  expect(scroller?.getAttribute('aria-live')).toBe('polite');
  expect(scroller?.style.paddingBottom).toBe('48px');
  expect(host.textContent).toContain('Saved rows');
  expect(host.textContent).toContain('Live response');
  expect(host.textContent).toContain('Could not send your response. Try again.');
  await act(async () => {
    button('Load earlier activity')?.click();
    button('Jump to latest (2)')?.click();
    button('Try again')?.click();
    button('Start new chat')?.click();
    scroller?.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  expect(callbacks.onLoadOlder).toHaveBeenCalledTimes(1);
  expect(callbacks.onJumpToLatest).toHaveBeenCalledTimes(1);
  expect(callbacks.onRetryPersistence).toHaveBeenCalledTimes(1);
  expect(callbacks.onStartNewChat).toHaveBeenCalledTimes(1);
  expect(callbacks.onScroll).toHaveBeenCalledTimes(1);
});

test('keeps recovery, loading, working, and empty presentation distinct', async () => {
  await render({ resumeState: 'failed', onStartNewChat: callbacks.onStartNewChat });
  expect(host.textContent).toContain('This chat is still available to read. Send a message to try again.');

  await render({ initialLoading: true });
  expect(host.textContent).not.toContain('Ready when you are');

  await render({ isWorking: true });
  expect(host.textContent).toContain('Working');

  await render();
  expect(host.textContent).toContain('Ready when you are');
});

test('the empty chat action focuses composition without creating another chat', async () => {
  const onCompose = vi.fn();
  await render({ onCompose, onStartNewChat: callbacks.onStartNewChat });
  await act(async () => button('Explore this project')?.click());
  expect(onCompose).toHaveBeenCalledOnce();
  expect(callbacks.onStartNewChat).not.toHaveBeenCalled();

  await render({ hasTranscriptContent: true, onCompose, transcriptContent: <p>First message</p> });
  expect(host.textContent).not.toContain('Ready when you are');
  expect(button('Explore this project')).toBeUndefined();

  await render({ error: 'Could not load this conversation.', onCompose });
  expect(host.textContent).not.toContain('Ready when you are');
});

test('renders turn-local persistence fault with reconnect action and omits start new chat', async () => {
  await render({
    hasTranscriptContent: true,
    hasIncompleteOutput: true,
    isTurnLocalFault: true,
    onStartNewChat: callbacks.onStartNewChat,
    onRetryPersistence: callbacks.onRetryPersistence,
  });

  expect(host.textContent).toContain('This turn did not finish.');
  expect(button('Reconnect and continue')).toBeDefined();
  expect(button('Start new chat')).toBeUndefined();
  expect(button('Try again')).toBeUndefined();

  await act(async () => {
    button('Reconnect and continue')?.click();
  });
  expect(callbacks.onRetryPersistence).toHaveBeenCalledTimes(1);
  expect(callbacks.onStartNewChat).not.toHaveBeenCalled();
});
