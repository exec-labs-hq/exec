import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { useTruncation } from '../../node_modules/@astryxdesign/core/dist/Text/useTruncation.js';

describe('Astryx Truncation Ref Lifecycle Invariants', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    // @ts-expect-error test environment setup
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get() { return 500; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 100; } });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('must not call setState or trigger re-renders when ref is detached with null', async () => {
    let renderCount = 0;
    let hookResult: ReturnType<typeof useTruncation> | undefined;

    function TestComponent() {
      renderCount++;
      hookResult = useTruncation({ maxLines: 1 });
      return <span ref={hookResult.ref}>Truncated text</span>;
    }

    await act(async () => {
      root.render(<TestComponent />);
    });

    expect(hookResult?.isTruncated).toBe(true);
    const renderCountAfterMount = renderCount;

    // Detach the ref by passing null (simulating unmount or ref detachment during commit)
    await act(async () => {
      hookResult!.ref(null);
    });

    // Invariant: Detaching a ref must NOT schedule state updates or cause re-renders.
    expect(renderCount).toBe(renderCountAfterMount);
  });

  it('safely unmounts a large batch of overflowing tabs without triggering maximum update depth', async () => {
    function TabItem({ id }: { id: number }) {
      return (
        <div>
          <Text maxLines={1}>Tab title {id} with long text content</Text>
          <Heading level={4} maxLines={1}>Heading {id}</Heading>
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
});
