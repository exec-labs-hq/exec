import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFloatingPosition, type FloatingPositionOptions } from '../useFloatingPosition.js';

function TestFloatingComponent(props: FloatingPositionOptions & { onRender?: (state: ReturnType<typeof useFloatingPosition>) => void }) {
  const position = useFloatingPosition(props);
  props.onRender?.(position);
  return (
    <div
      ref={position.floatingRef}
      data-testid="floating-menu"
      data-placement={position.placement}
      data-align-right={String(position.alignRight)}
      data-max-height={position.maxHeight !== undefined ? String(position.maxHeight) : 'undefined'}
    />
  );
}

describe('useFloatingPosition', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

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

  it('preserves preferred placement in unlaid-out test environments', async () => {
    let captured: ReturnType<typeof useFloatingPosition> | undefined;
    await act(async () => {
      root.render(
        <TestFloatingComponent
          preferredPlacement="bottom"
          onRender={(p) => { captured = p; }}
        />,
      );
    });

    expect(captured?.placement).toBe('bottom');
    expect(captured?.alignRight).toBe(false);
  });

  it('flips to top when space below is tight and space above has room', async () => {
    // Mock parent getBoundingClientRect near bottom of screen
    host.getBoundingClientRect = () => ({
      top: 600,
      bottom: 630,
      left: 100,
      right: 200,
      width: 100,
      height: 30,
      x: 100,
      y: 600,
      toJSON: () => ({}),
    });

    Object.defineProperty(window, 'innerHeight', { value: 700, writable: true, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1000, writable: true, configurable: true });

    let captured: ReturnType<typeof useFloatingPosition> | undefined;
    await act(async () => {
      root.render(
        <TestFloatingComponent
          preferredPlacement="bottom"
          maxAllowedHeight={320}
          onRender={(p) => { captured = p; }}
        />,
      );
    });

    // Space below: 700 - 630 - 6 - 8 = 56px (< 220)
    // Space above: 600 - 6 - 8 = 586px (> 56)
    // Placement should flip to 'top' and maxHeight capped at maxAllowedHeight (320px)
    expect(captured?.placement).toBe('top');
    expect(captured?.maxHeight).toBe(320);
  });

  it('flips to bottom when space above is tight and space below has room', async () => {
    // Mock parent near top of screen
    host.getBoundingClientRect = () => ({
      top: 50,
      bottom: 80,
      left: 100,
      right: 200,
      width: 100,
      height: 30,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    Object.defineProperty(window, 'innerHeight', { value: 800, writable: true, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1000, writable: true, configurable: true });

    let captured: ReturnType<typeof useFloatingPosition> | undefined;
    await act(async () => {
      root.render(
        <TestFloatingComponent
          preferredPlacement="top"
          maxAllowedHeight={320}
          onRender={(p) => { captured = p; }}
        />,
      );
    });

    // Space above: 50 - 6 - 8 = 36px (< 220)
    // Space below: 800 - 80 - 6 - 8 = 706px (> 36)
    // Placement should flip to 'bottom'
    expect(captured?.placement).toBe('bottom');
    expect(captured?.maxHeight).toBe(320);
  });

  it('clamps maxHeight to available space when space is constrained', async () => {
    // Space above is only 150px
    host.getBoundingClientRect = () => ({
      top: 150,
      bottom: 180,
      left: 100,
      right: 200,
      width: 100,
      height: 30,
      x: 100,
      y: 150,
      toJSON: () => ({}),
    });

    Object.defineProperty(window, 'innerHeight', { value: 200, writable: true, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1000, writable: true, configurable: true });

    let captured: ReturnType<typeof useFloatingPosition> | undefined;
    await act(async () => {
      root.render(
        <TestFloatingComponent
          preferredPlacement="top"
          maxAllowedHeight={320}
          onRender={(p) => { captured = p; }}
        />,
      );
    });

    // Space above: 150 - 36 (top bar) - 6 - 8 = 100px
    // Space below: 200 - 180 - 6 - 8 = 6px
    // Above has more room, stays 'top', maxHeight constrained to 100px
    expect(captured?.placement).toBe('top');
    expect(captured?.maxHeight).toBe(100);
  });

  it('flips alignRight when menu would overflow the right viewport boundary', async () => {
    // Parent near the right edge of viewport (vw = 1000, parent at left 900)
    host.getBoundingClientRect = () => ({
      top: 300,
      bottom: 330,
      left: 900,
      right: 980,
      width: 80,
      height: 30,
      x: 900,
      y: 300,
      toJSON: () => ({}),
    });

    Object.defineProperty(window, 'innerHeight', { value: 800, writable: true, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 1000, writable: true, configurable: true });

    let captured: ReturnType<typeof useFloatingPosition> | undefined;
    await act(async () => {
      root.render(
        <TestFloatingComponent
          preferredPlacement="bottom"
          menuWidth={256}
          onRender={(p) => { captured = p; }}
        />,
      );
    });

    // 900 + 256 = 1156 > 1000 - 8 (992) => overflows right
    // 980 - 256 = 724 >= 8 => has room to align right
    expect(captured?.alignRight).toBe(true);
  });
});
