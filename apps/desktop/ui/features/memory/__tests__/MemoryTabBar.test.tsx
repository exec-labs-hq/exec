import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryTabBar } from '../components/MemoryTabBar.js';

let host: HTMLDivElement;
let root: Root;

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

describe('MemoryTabBar', () => {
  it('renders all three tabs with correct initial active state', async () => {
    await act(async () => {
      root.render(
        <MemoryTabBar
          activeTab="memories"
          onTabChange={vi.fn()}
          pendingCount={0}
        />,
      );
    });

    const tablist = host.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();
    expect(tablist?.getAttribute('aria-label')).toBe('Memory views');
    expect(tablist?.className).toContain('w-max min-w-full');
    expect(tablist?.parentElement?.className).toContain('overflow-x-auto');

    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(3);
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Memory'),
      expect.stringContaining('Preview'),
      expect.stringContaining('Trajectories'),
    ]);
    expect(tabs[0]?.textContent).not.toContain('Memories');
    expect(tabs[1]?.textContent).not.toContain('Review');

    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('false');
  });

  it('calls onTabChange when a tab is clicked', async () => {
    const onTabChange = vi.fn();
    await act(async () => {
      root.render(
        <MemoryTabBar
          activeTab="memories"
          onTabChange={onTabChange}
          pendingCount={0}
        />,
      );
    });

    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    await act(async () => {
      tabs[1]?.click();
    });

    expect(onTabChange).toHaveBeenCalledWith('review');

    await act(async () => {
      tabs[2]?.click();
    });

    expect(onTabChange).toHaveBeenCalledWith('trajectories');
  });

  it('renders sleek pending count badge when pendingCount > 0', async () => {
    await act(async () => {
      root.render(
        <MemoryTabBar
          activeTab="memories"
          onTabChange={vi.fn()}
          pendingCount={5}
        />,
      );
    });

    const reviewTab = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1];
    expect(reviewTab?.textContent).toContain('5');

    const badge = reviewTab?.querySelector('[aria-label="5 pending review"]');
    expect(badge).not.toBeNull();
  });

  it('caps pending count at 99+', async () => {
    await act(async () => {
      root.render(
        <MemoryTabBar
          activeTab="memories"
          onTabChange={vi.fn()}
          pendingCount={120}
        />,
      );
    });

    const reviewTab = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1];
    expect(reviewTab?.textContent).toContain('99+');
  });

  it('supports keyboard navigation across tabs', async () => {
    const onTabChange = vi.fn();
    await act(async () => {
      root.render(
        <MemoryTabBar
          activeTab="memories"
          onTabChange={onTabChange}
          pendingCount={0}
        />,
      );
    });

    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    expect(onTabChange).toHaveBeenCalledWith('review');

    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });

    expect(onTabChange).toHaveBeenCalledWith('trajectories');
  });
});
