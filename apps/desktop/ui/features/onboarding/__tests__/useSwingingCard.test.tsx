import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useSwingingCard } from '../runtime/useSwingingCard.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;
let reducedMotion = false;
let docHidden = false;
let nextRafId = 0;
let rafCalls = 0;
const cancelledIds: number[] = [];
const pendingFrames = new Map<number, FrameRequestCallback>();
const observeSpy = vi.fn();
const disconnectSpy = vi.fn();

class FakeResizeObserver {
  observe = observeSpy;
  unobserve = vi.fn();
  disconnect = disconnectSpy;
}

let originalHiddenDescriptor: PropertyDescriptor | undefined;

function CardRig(): React.JSX.Element {
  const stage = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const strapLeft = useRef<SVGPathElement>(null);
  const strapRight = useRef<SVGPathElement>(null);
  const joint = useRef<SVGCircleElement>(null);
  useSwingingCard({ stage, card, strapLeft, strapRight, joint });
  return (
    <div ref={stage} data-testid="stage">
      <svg>
        <path ref={strapLeft} />
        <path ref={strapRight} />
        <circle ref={joint} />
      </svg>
      <div ref={card} data-testid="card" />
    </div>
  );
}

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<CardRig />);
  });
}

function stepFrames(maxFrames: number, startAt = window.performance.now()): { now: number; ran: number } {
  let now = startAt;
  let ran = 0;
  while (ran < maxFrames && pendingFrames.size > 0) {
    const entry = pendingFrames.entries().next().value;
    if (!entry) break;
    const [id, callback] = entry;
    pendingFrames.delete(id);
    now += 34;
    callback(now);
    ran += 1;
  }
  return { now, ran };
}

beforeEach(() => {
  reducedMotion = false;
  docHidden = false;
  nextRafId = 0;
  rafCalls = 0;
  cancelledIds.length = 0;
  pendingFrames.clear();
  observeSpy.mockReset();
  disconnectSpy.mockReset();

  originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => docHidden,
  });

  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));

  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback: FrameRequestCallback) => {
    rafCalls += 1;
    const id = ++nextRafId;
    pendingFrames.set(id, callback);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
    cancelledIds.push(id);
    pendingFrames.delete(id);
  });

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  pendingFrames.clear();
  if (originalHiddenDescriptor) {
    Object.defineProperty(document, 'hidden', originalHiddenDescriptor);
  } else {
    Reflect.deleteProperty(document, 'hidden');
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('mounts with zero requestAnimationFrame calls when prefers-reduced-motion is enabled', async () => {
  reducedMotion = true;
  await mount();

  expect(rafCalls).toBe(0);
  expect(pendingFrames.size).toBe(0);
  expect(host.querySelector<HTMLElement>('[data-testid="card"]')?.dataset.face).toBe('front');
});

test('schedules initial swing, settles to zero idle rAFs, and stays idle across visibilitychange while at rest', async () => {
  await mount();
  expect(rafCalls).toBe(1);
  expect(pendingFrames.size).toBe(1);

  const { ran } = stepFrames(500);
  expect(ran).toBeGreaterThan(1);
  expect(ran).toBeLessThan(500);
  expect(pendingFrames.size).toBe(0);

  rafCalls = 0;
  docHidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  docHidden = false;
  document.dispatchEvent(new Event('visibilitychange'));

  expect(rafCalls).toBe(0);
  expect(pendingFrames.size).toBe(0);
});

test('pauses rAF when document becomes hidden mid-swing and cancels rAF + disconnects ResizeObserver on unmount', async () => {
  await mount();
  expect(observeSpy).toHaveBeenCalledTimes(1);
  expect(pendingFrames.size).toBe(1);

  const first = stepFrames(2);
  expect(pendingFrames.size).toBe(1);

  docHidden = true;
  stepFrames(1, first.now);
  expect(pendingFrames.size).toBe(0);

  rafCalls = 0;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(rafCalls).toBe(0);

  docHidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(rafCalls).toBe(1);
  expect(pendingFrames.size).toBe(1);

  const [activeRafId] = pendingFrames.keys();
  await act(async () => {
    root.unmount();
  });

  expect(cancelledIds).toContain(activeRafId);
  expect(pendingFrames.size).toBe(0);
  expect(disconnectSpy).toHaveBeenCalledTimes(1);
});
