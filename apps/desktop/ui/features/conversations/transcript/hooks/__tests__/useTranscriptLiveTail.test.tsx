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
