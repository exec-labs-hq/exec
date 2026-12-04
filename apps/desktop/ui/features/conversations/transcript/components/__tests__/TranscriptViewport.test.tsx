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
  onRetryLoad: vi.fn(),
  onCloseConversation: vi.fn(),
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

function toastText(): string {
  return [...document.body.querySelectorAll('[data-exec-standalone-toast]')]
    .map((candidate) => candidate.textContent ?? '')
    .join(' ');
}

function toastButton(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-standalone-toast] button')]
    .find((candidate) => candidate.textContent?.includes(text));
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
  expect(scroller?.classList.contains('surface-stage')).toBe(false);
  expect(scroller?.style.paddingBottom).toBe('48px');
  expect(host.textContent).toContain('Saved rows');
  expect(host.textContent).toContain('Live response');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toastText()).toContain('Could not send your response. Try again.');
  expect(toastText()).toContain('The latest response was not saved completely.');
  await act(async () => {
    button('Load earlier activity')?.click();
    button('Jump to latest (2)')?.click();
    toastButton('Try again')?.click();
    scroller?.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await act(async () => {
    toastButton('Start new chat')?.click();
  });
  expect(callbacks.onLoadOlder).toHaveBeenCalledTimes(1);
  expect(callbacks.onJumpToLatest).toHaveBeenCalledTimes(1);
  expect(callbacks.onRetryPersistence).toHaveBeenCalledTimes(1);
  expect(callbacks.onStartNewChat).toHaveBeenCalledTimes(1);
  expect(callbacks.onScroll).toHaveBeenCalledTimes(1);
});

test('keeps recovery, loading, working, and empty presentation distinct', async () => {
  await render({ resumeState: 'failed', onStartNewChat: callbacks.onStartNewChat });
  expect(host.textContent).not.toContain('This chat is still available to read. Send a message to try again.');

  await render({ initialLoading: true });
  expect(host.textContent).not.toContain('Ready when you are');
  expect(scrollRef.current?.classList.contains('surface-stage')).toBe(false);

  await render({ isWorking: true });
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Working');
  expect(host.querySelector('[role="status"] svg')?.getAttribute('aria-hidden')).toBe('true');
  expect(host.textContent).not.toContain('Ready when you are');
  expect(scrollRef.current?.classList.contains('surface-stage')).toBe(false);

  await render();
  expect(host.textContent).toContain('Ready when you are');
  expect(scrollRef.current?.classList.contains('surface-stage')).toBe(true);

  await render({ emptyContent: <p>Custom welcome</p> });
  expect(host.textContent).toContain('Custom welcome');
  expect(scrollRef.current?.classList.contains('surface-stage')).toBe(false);
});

test('the empty chat action focuses composition without creating another chat', async () => {
  const onCompose = vi.fn();
  await render({ onCompose, onStartNewChat: callbacks.onStartNewChat });
  await act(async () => button('Plan a project')?.click());
  expect(onCompose).toHaveBeenCalledOnce();
  expect(callbacks.onStartNewChat).not.toHaveBeenCalled();

  await render({ hasTranscriptContent: true, onCompose, transcriptContent: <p>First message</p> });
  expect(host.textContent).not.toContain('Ready when you are');
  expect(button('Plan a project')).toBeUndefined();

  await render({ error: 'Could not load this conversation.', onCompose });
  expect(host.textContent).not.toContain('Ready when you are');
});

test.each([
  ['Design in Canvas', 'Canvas'],
  ['Research in Browser', 'Browser'],
  ['Create an Artifact', 'Artifact'],
])('the short %s suggestion prefills its full feature request', async (label, feature) => {
  const onCompose = vi.fn();
  await render({ onCompose, onStartNewChat: callbacks.onStartNewChat });
  const action = button(label);
  expect(action?.textContent).toBe(label);
  expect(onCompose).not.toHaveBeenCalled();
  await act(async () => action?.click());
  expect(onCompose).toHaveBeenCalledOnce();
  const prompt = onCompose.mock.calls[0]![0] as string;
  expect(prompt).toContain(feature);
  expect(prompt.length).toBeGreaterThan(label.length);
  expect(host.textContent).not.toContain(prompt);
  expect(callbacks.onStartNewChat).not.toHaveBeenCalled();
});

test('renders turn-local persistence fault with reconnect action and omits start new chat', async () => {
  await render({
    hasTranscriptContent: true,
    hasIncompleteOutput: true,
    isTurnLocalFault: true,
    onStartNewChat: callbacks.onStartNewChat,
    onRetryPersistence: callbacks.onRetryPersistence,
  });

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toastText()).toContain('This turn did not finish.');
  expect(toastButton('Reconnect and continue')).toBeDefined();
  expect(toastButton('Start new chat')).toBeUndefined();
  expect(toastButton('Try again')).toBeUndefined();

  await act(async () => {
    toastButton('Reconnect and continue')?.click();
  });
  expect(callbacks.onRetryPersistence).toHaveBeenCalledTimes(1);
  expect(callbacks.onStartNewChat).not.toHaveBeenCalled();
});

test('an unavailable conversation offers closure instead of a futile load retry', async () => {
  await render({ error: 'This conversation is no longer available.', conversationUnavailable: true,
    onRetryLoad: callbacks.onRetryLoad, onCloseConversation: callbacks.onCloseConversation });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toastText()).toContain('This conversation is no longer available.');
  expect(button('Close tab')).toBeDefined();
  expect(button('Try again')).toBeUndefined();
  await act(async () => button('Close tab')?.click());
  expect(callbacks.onCloseConversation).toHaveBeenCalledOnce();
});

test('a temporary load failure offers a retry without dismissing the tab', async () => {
  await render({ error: 'Could not load this coding conversation. Try again.',
    onRetryLoad: callbacks.onRetryLoad, onCloseConversation: callbacks.onCloseConversation });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toastText()).toContain('Could not load this coding conversation. Try again.');
  expect(button('Try again')).toBeDefined();
  expect(button('Close tab')).toBeUndefined();
  await act(async () => button('Try again')?.click());
  expect(callbacks.onRetryLoad).toHaveBeenCalledOnce();
  expect(callbacks.onCloseConversation).not.toHaveBeenCalled();
});

test('offers an uncounted jump while reading away from an active response', async () => {
  const liveResponse = { hasLiveTailAway: true };
  await render({ hasTranscriptContent: true, ...liveResponse });
  expect(button('Jump to latest')?.textContent).toBe('Jump to latest');
  await act(async () => button('Jump to latest')?.click());
  expect(callbacks.onJumpToLatest).toHaveBeenCalledOnce();

  await render({ hasTranscriptContent: true, pendingItemCount: 2, ...liveResponse });
  expect(button('Jump to latest')?.textContent).toBe('Jump to latest (2)');

  await render({ hasTranscriptContent: true });
  expect(button('Jump to latest')).toBeUndefined();
});
