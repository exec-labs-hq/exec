import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useTranscriptLiveTail } from '../useTranscriptLiveTail.js';

let host: HTMLDivElement;
let root: Root;
let mounted = false;
let current: ReturnType<typeof useTranscriptLiveTail> | null = null;
let frames: Array<{ id: number; callback: FrameRequestCallback }>;
let nextFrame = 1;
let cancelFrame: ReturnType<typeof vi.spyOn>;

function Probe({
  conversationId = 'conversation_1',
  itemCount = 0,
  streamedLength = 0,
}: {
  conversationId?: string;
  itemCount?: number;
  streamedLength?: number;
}): React.JSX.Element {
  const atLatestRef = useRef(true);
  current = useTranscriptLiveTail({ conversationId, atLatestRef, itemCount, streamedLength });
  return <div ref={current.scrollRef} onScroll={current.onScroll} />;
}

async function render(props: React.ComponentProps<typeof Probe> = {}): Promise<void> {
  await act(async () => {
    root.render(<Probe {...props} />);
    mounted = true;
    await Promise.resolve();
  });
}

function scroller(): HTMLDivElement {
  const value = host.querySelector('div');
  expect(value).toBeDefined();
  return value!;
}

function setMetrics(target: HTMLDivElement, scrollTop: number): void {
  Object.defineProperties(target, {
    scrollHeight: { configurable: true, value: 2_000 },
    scrollTop: { configurable: true, value: scrollTop },
    clientHeight: { configurable: true, value: 600 },
  });
}

async function runNextFrame(): Promise<void> {
  const frame = frames.shift();
  expect(frame).toBeDefined();
  await act(async () => frame?.callback(0));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  frames = [];
  nextFrame = 1;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextFrame;
    nextFrame += 1;
    frames.push({ id, callback });
    return id;
  });
  cancelFrame = vi.spyOn(window, 'cancelAnimationFrame');
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  mounted = false;
  host.remove();
  vi.restoreAllMocks();
});

test('retains live-tail state for programmatic scroll events and honors reader scroll-away', async () => {
  await render();
  const target = scroller();
  const scrollTo = vi.fn();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: scrollTo });
  setMetrics(target, 1_200);

  current?.scrollToBottom('smooth');
  current?.onScroll({ currentTarget: target } as never);
  expect(current?.isAtLatest).toBe(true);

  await runNextFrame();
  expect(scrollTo).toHaveBeenCalledWith({ top: 2_000, behavior: 'smooth' });
  setMetrics(target, 1_400);
  await runNextFrame();
  expect(current?.isAtLatest).toBe(true);

  setMetrics(target, 1_200);
  await act(async () => current?.onScroll({ currentTarget: target } as never));
  expect(current?.isAtLatest).toBe(false);
});

test('cancels outstanding animation frames when the transcript unmounts', async () => {
  await render();
  const target = scroller();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: vi.fn() });
  setMetrics(target, 1_400);

  current?.scrollToBottom();
  expect(frames).toHaveLength(1);
  const pendingFrame = frames[0]?.id;

  await act(async () => root.unmount());
  mounted = false;
  expect(cancelFrame).toHaveBeenCalledWith(pendingFrame);
});

test('reader scrolling upward cancels a queued follow before it can move the viewport', async () => {
  await render();
  const target = scroller();
  const scrollTo = vi.fn();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: scrollTo });
  setMetrics(target, 1_400);
  current?.scrollToBottom();
  current?.scrollToBottom();

  setMetrics(target, 1_200);
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(false);
  while (frames.length > 0) await runNextFrame();
  expect(scrollTo).not.toHaveBeenCalled();

  await render({ streamedLength: 100 });
  expect(frames).toHaveLength(0);
});

test('reader scrolling upward interrupts follow even inside the latest threshold', async () => {
  await render();
  const target = scroller();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: vi.fn() });
  setMetrics(target, 1_400);
  current?.scrollToBottom();
  await runNextFrame();

  setMetrics(target, 1_380);
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(false);
  while (frames.length > 0) await runNextFrame();
  expect(current?.isAtLatest).toBe(false);
});

test('a queued follow cannot scroll a different conversation on the reused element', async () => {
  await render();
  const target = scroller();
  const scrollTo = vi.fn();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: scrollTo });
  setMetrics(target, 1_400);
  current?.scrollToBottom();

  await render({ conversationId: 'conversation_2' });
  while (frames.length > 0) await runNextFrame();
  expect(scrollTo).not.toHaveBeenCalled();
  expect(current?.isAtLatest).toBe(true);
});

test('content shrink clamping does not interrupt an automatic follow', async () => {
  await render();
  const target = scroller();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: vi.fn() });
  setMetrics(target, 1_400);
  current?.scrollToBottom();

  Object.defineProperties(target, {
    scrollHeight: { configurable: true, value: 1_800 },
    scrollTop: { configurable: true, value: 1_200 },
  });
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(true);
  await runNextFrame();
  await runNextFrame();
  expect(current?.isAtLatest).toBe(true);
});

test('repeated upward motion and stationary events keep following paused near the bottom', async () => {
  await render();
  const target = scroller();
  const scrollTo = vi.fn();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: scrollTo });
  setMetrics(target, 1_400);
  current?.scrollToBottom();

  for (const top of [1_380, 1_360, 1_360]) {
    setMetrics(target, top);
    await act(async () => target.dispatchEvent(new Event('scroll')));
    expect(current?.isAtLatest).toBe(false);
  }
  while (frames.length > 0) await runNextFrame();
  await render({ streamedLength: 100 });
  expect(frames).toHaveLength(0);
  expect(scrollTo).not.toHaveBeenCalled();

  setMetrics(target, 1_390);
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(true);
  await render({ streamedLength: 200 });
  await runNextFrame();
  expect(scrollTo).toHaveBeenCalledOnce();
});

async function pauseAbove(target: HTMLDivElement): Promise<void> {
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: vi.fn() });
  setMetrics(target, 1_400);
  current?.scrollToBottom();
  await runNextFrame();
  await runNextFrame();
  setMetrics(target, 1_000);
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(false);
}

test('a paused reader whose content shrinks to the bottom is following again', async () => {
  await render();
  const target = scroller();
  await pauseAbove(target);

  // Collapsing content clamps scrollTop to the new bottom without moving above it.
  Object.defineProperties(target, {
    scrollHeight: { configurable: true, value: 1_600 },
    scrollTop: { configurable: true, value: 1_000 },
  });
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(true);
});

test('elastic overscroll bouncing back to the exact bottom is not a scroll-away', async () => {
  await render();
  const target = scroller();
  Object.defineProperty(target, 'scrollTo', { configurable: true, value: vi.fn() });
  setMetrics(target, 1_400);
  current?.scrollToBottom();
  await runNextFrame();
  await runNextFrame();

  for (const top of [1_412, 1_406, 1_400]) {
    setMetrics(target, top);
    await act(async () => target.dispatchEvent(new Event('scroll')));
    expect(current?.isAtLatest).toBe(true);
  }
});

test('a reader dragging the scrollbar to the bottom resumes following', async () => {
  await render();
  const target = scroller();
  await pauseAbove(target);

  setMetrics(target, 1_400);
  await act(async () => target.dispatchEvent(new Event('scroll')));
  expect(current?.isAtLatest).toBe(true);
});
