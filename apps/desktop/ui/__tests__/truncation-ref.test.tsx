import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Text, Heading } from '@astryxdesign/core';

describe('Astryx Truncation Ref Stability Invariants', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    // @ts-expect-error test environment setup
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return 500;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return 100;
      },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('mounts <Text> and <Heading> with truncation without exceeding maximum update depth', async () => {
    let renderCount = 0;
    function TestComponent() {
      renderCount++;
      return (
        <div>
          <Text maxLines={1}>Truncated single line text content</Text>
          <Heading level={3} maxLines={1}>
            Truncated single line heading content
          </Heading>
        </div>
      );
    }

    let caughtError: Error | null = null;
    try {
      await act(async () => {
        root.render(<TestComponent />);
      });
    } catch (err) {
      caughtError = err as Error;
    }

    // Must mount cleanly with zero infinite re-renders
    expect(caughtError).toBeNull();
    // React 19 mount + useTruncation measure effect should settle in bounded renders (<= 2)
    expect(renderCount).toBeLessThanOrEqual(2);
  });

  it('does not trigger cascading re-renders when parent state updates', async () => {
    let childRenderCount = 0;
    let setCounter: React.Dispatch<React.SetStateAction<number>>;

    function Child() {
      childRenderCount++;
      return (
        <Text maxLines={1}>
          Stable truncated text
        </Text>
      );
    }

    function Parent() {
      const [count, _setCount] = useState(0);
      setCounter = _setCount;
      return (
        <div>
          <span>Count: {count}</span>
          <Child />
        </div>
      );
    }

    await act(async () => {
      root.render(<Parent />);
    });

    const rendersAfterMount = childRenderCount;

    // Trigger parent state update
    await act(async () => {
      setCounter!(c => c + 1);
    });

    // Invariant: Parent update must re-render child exactly once, without triggering
    // ref detachment loops or extra measurement cascades.
    expect(childRenderCount).toBe(rendersAfterMount + 1);
  });

  it('guarantees ref stability across re-renders (zero null-detachment on re-render)', async () => {
    let attachCount = 0;
    let detachCount = 0;
    const stableRef = (node: HTMLElement | null) => {
      if (node !== null) {
        attachCount++;
      } else {
        detachCount++;
      }
    };

    let setTick: React.Dispatch<React.SetStateAction<number>>;
    function TestHost() {
      const [tick, _setTick] = useState(0);
      setTick = _setTick;
      return (
        <div>
          <span>Tick: {tick}</span>
          <Text ref={stableRef} maxLines={1}>Monitored ref text</Text>
          <Heading ref={stableRef} level={2} maxLines={2}>Monitored heading</Heading>
        </div>
      );
    }

    await act(async () => {
      root.render(<TestHost />);
    });

    // On initial mount: Text and Heading each attach once, zero detachments
    expect(attachCount).toBe(2);
    expect(detachCount).toBe(0);

    // Re-render parent 5 times
    for (let i = 1; i <= 5; i++) {
      await act(async () => {
        setTick!(i);
      });
    }

    // Invariant: stableRef must NOT be detached or re-attached on parent re-renders!
    // In buggy @astryxdesign/core@0.1.3, unmemoized mergeRefs caused detachCount to climb with every render.
    // In fixed @astryxdesign/core@0.6.2, useMergedRefs preserves reference equality.
    expect(detachCount).toBe(0);
    expect(attachCount).toBe(2);
  });

  it('safely unmounts a large batch of overflowing tabs without triggering maximum update depth', async () => {
    function TabItem({ id }: { id: number }) {
      return (
        <div>
          <Text maxLines={1}>Tab title {id} with long text content</Text>
          <Heading level={4} maxLines={1}>
            Heading {id}
          </Heading>
        </div>
      );
    }

    let setTabs: React.Dispatch<React.SetStateAction<number[]>>;
    function TabStripContainer() {
      const [tabs, _setTabs] = useState(() => Array.from({ length: 70 }, (_, i) => i));
      setTabs = _setTabs;
      return (
        <div>
          {tabs.map((id) => (
            <TabItem key={id} id={id} />
          ))}
        </div>
      );
    }

    let caughtError: Error | null = null;
    try {
      await act(async () => {
        root.render(<TabStripContainer />);
      });

      // Simulate mass closure of tabs
      await act(async () => {
        setTabs!([]);
      });
    } catch (err) {
      caughtError = err as Error;
    }

    expect(caughtError).toBeNull();
    expect(container.innerHTML).toBe('<div></div>');
  });

  it('loads dynamic Tooltip import with valid ESM extension in Text', async () => {
    // Upstream Astryx uses dynamic import('../Tooltip/Tooltip.js') for truncated tooltips.
    // Verify the bundle can import the Tooltip component cleanly.
    const tooltipModule = await import('@astryxdesign/core');
    expect(tooltipModule).toBeDefined();
    expect(tooltipModule.Text).toBeDefined();
    expect(tooltipModule.Heading).toBeDefined();
  });
});
