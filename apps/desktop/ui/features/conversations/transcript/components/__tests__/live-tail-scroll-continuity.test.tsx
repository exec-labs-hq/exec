import { act, useRef, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useTranscriptLiveTail } from '../../hooks/useTranscriptLiveTail.js';
import { createTurnDeltaTail } from '../../model/stream.js';
import { HarnessThreadLiveTail } from '../HarnessThreadTimeline.js';
import { TranscriptViewport } from '../TranscriptViewport.js';

let host: HTMLDivElement;
let root: Root;
let liveTail: ReturnType<typeof useTranscriptLiveTail>;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let now: number;
let scrollTop: number;
let scrollTo: ReturnType<typeof vi.fn>;

const originalText = 'Already received response. '.repeat(8);

function Probe({ text, pendingItemCount = 0 }: { text: string; pendingItemCount?: number }): React.JSX.Element {
  const atLatestRef = useRef(true);
  liveTail = useTranscriptLiveTail({
    conversationId: 'conversation-1', atLatestRef, itemCount: 0, streamedLength: text.length,
  });
  const tailProps = {
    tails: [createTurnDeltaTail({
      conversationId: 'conversation-1', execTurnId: 'turn-1', itemId: 'message-1',
      baselineAssistantSequence: 0, text,
    })],
  };
  const viewportProps: ComponentProps<typeof TranscriptViewport> = {
    scrollRef: liveTail.scrollRef, onScroll: liveTail.onScroll, scrollPaddingBottom: 48,
    error: null, initialLoading: false, hasTranscriptContent: true, isWorking: false,
    hasOlder: false, loadingOlder: false, onLoadOlder: () => undefined,
    pendingItemCount, hasLiveTailAway: !liveTail.isAtLatest && tailProps.tails.length > 0,
    onJumpToLatest: () => {
      liveTail.markAtLatest();
      liveTail.scrollToBottom();
    },
    transcriptContent: <p data-testid="history">Saved history stays available.</p>,
    liveTailContent: <HarnessThreadLiveTail {...tailProps} />,
    hasIncompleteOutput: false, reconnecting: false, decisionError: null,
  };
  return <TranscriptViewport {...viewportProps} />;
}

async function render(text = originalText, pendingItemCount = 0): Promise<void> {
  await act(async () => root.render(<Probe text={text} pendingItemCount={pendingItemCount} />));
}

async function advanceFrames(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    now += 50;
    const callbacks = [...frames.values()];
    frames.clear();
    await act(async () => callbacks.forEach(callback => callback(now)));
  }
}

function scroller(): HTMLDivElement {
  return host.querySelector<HTMLDivElement>('.thread-scroller')!;
}

function response(): HTMLDivElement | null {
  return host.querySelector<HTMLDivElement>('.text-transcript');
}

async function readAt(top: number): Promise<void> {
  scrollTop = top;
  await act(async () => scroller().dispatchEvent(new Event('scroll', { bubbles: true })));
}

function installScrollMetrics(): void {
  Object.defineProperties(scroller(), {
    scrollHeight: { configurable: true, get: () => 2_000 },
    clientHeight: { configurable: true, get: () => 600 },
    scrollTop: { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
    scrollTo: { configurable: true, value: scrollTo },
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  frames = new Map();
  nextFrame = 0;
  now = 0;
  scrollTop = 1_400;
  scrollTo = vi.fn(({ top }: ScrollToOptions) => { scrollTop = Math.min(top ?? 0, 1_400); });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test('scrolling away preserves the live response and returning never replays received text', async () => {
  await render();
  installScrollMetrics();
  await advanceFrames(30);
  const message = response();
  const wrapper = message?.parentElement;
  const paragraph = message?.querySelector('[role="paragraph"]');
  const history = host.querySelector('[data-testid="history"]');
  expect(message?.textContent).toContain(originalText.trim());
  expect(paragraph).not.toBeNull();
  scrollTo.mockClear();

  await readAt(1_000);
  expect(liveTail.isAtLatest).toBe(false);
  expect(response(), 'reader scroll-away must not unmount the live response').toBe(message);
  expect(response()?.parentElement).toBe(wrapper);
  expect(response()?.querySelector('[role="paragraph"]')).toBe(paragraph);

  await render(`${originalText}Newly received tokens.`, 1);
  await advanceFrames(10);
  expect(scrollTop).toBe(1_000);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(response()?.textContent).toContain('Newly received tokens.');
  expect(response()?.querySelector('[role="paragraph"]')).toBe(paragraph);
  expect(host.querySelector('[data-testid="history"]')).toBe(history);

  await readAt(1_400);
  expect(liveTail.isAtLatest).toBe(true);
  expect(response()).toBe(message);
  expect(response()?.parentElement).toBe(wrapper);
  expect(response()?.querySelector('[role="paragraph"]')).toBe(paragraph);
  expect(response()?.textContent).toContain(originalText.trim());
  expect(response()?.textContent).toContain('Newly received tokens.');
});

test('an uncounted live-tail jump preserves received text and resumes following', async () => {
  await render();
  installScrollMetrics();
  await advanceFrames(30);
  const message = response();
  const wrapper = message?.parentElement;
  const paragraph = message?.querySelector('[role="paragraph"]');
  expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Jump to latest')).toBe(false);

  await readAt(1_000);
  await render(`${originalText}More live text.`);
  await advanceFrames(5);
  const jump = [...host.querySelectorAll('button')].find(button => button.textContent === 'Jump to latest');
  expect(jump).toBeDefined();
  expect(message?.textContent).toContain('More live text.');
  const receivedText = message?.textContent;
  scrollTo.mockClear();

  await act(async () => jump?.click());
  expect(liveTail.isAtLatest).toBe(true);
  expect(response()).toBe(message);
  expect(response()?.parentElement).toBe(wrapper);
  expect(response()?.querySelector('[role="paragraph"]')).toBe(paragraph);
  expect(response()?.textContent).toBe(receivedText);
  await advanceFrames(2);
  expect(scrollTop).toBe(1_400);
  expect(scrollTo).toHaveBeenCalledWith({ top: 2_000, behavior: 'instant' });
  expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Jump to latest')).toBe(false);
});
