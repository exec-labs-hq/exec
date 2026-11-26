import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, test, vi } from 'vitest';
import { panelId, SourceControlTabs, tabId, type SourceControlTab } from '../components/SourceControlTabs.js';

describe('SourceControlTabs', () => {
  test('uses proportional flex sizing, rounded-pill 99+ badge, and explicit active/idle borders', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          <SourceControlTabs
            scope="sc"
            selected="changes"
            changeCount={105}
            onSelect={vi.fn()}
          />,
        );
      });

      const tablist = host.querySelector<HTMLDivElement>('[role="tablist"]')!;
      expect(tablist.className).toContain('flex');
      expect(tablist.className).toContain('rounded-compact-control');
      expect(tablist.className).not.toContain('grid-cols-3');

      const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      expect(tabs).toHaveLength(3);
      expect(tabs[0]!.id).toBe(tabId('sc', 'changes'));
      expect(tabs[0]!.getAttribute('aria-controls')).toBe(panelId('sc', 'changes'));
      expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
      expect(tabs[0]!.getAttribute('aria-label')).toBe('Changes (105)');
      expect(tabs[0]!.className).toContain('flex-auto');
      expect(tabs[0]!.className).toContain('border-border');
      expect(tabs[0]!.className).toContain('bg-background');

      expect(tabs[1]!.getAttribute('aria-selected')).toBe('false');
      expect(tabs[1]!.className).toContain('border-transparent');
      expect(tabs[1]!.className).toContain('interactive-surface');

      const badge = tabs[0]!.querySelector('[aria-hidden="true"]')!;
      expect(badge.textContent).toBe('99+');
      expect(badge.className).toContain('rounded-pill');
      expect(badge.className).toContain('shrink-0');
      expect(badge.className).toContain('whitespace-nowrap');
      expect(badge.className).not.toContain('rounded-full');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  test('roves focus with ArrowRight/ArrowLeft/Home/End via ownerDocument instead of global document', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const popoutDoc = document.implementation.createHTMLDocument('Popout');
    const host = popoutDoc.createElement('div');
    popoutDoc.body.append(host);
    const root = createRoot(host);
    const onSelect = vi.fn<(tab: SourceControlTab) => void>();

    const renderSelected = async (selected: SourceControlTab) => {
      await act(async () => {
        root.render(
          <SourceControlTabs
            scope="popout-sc"
            selected={selected}
            changeCount={3}
            onSelect={onSelect}
          />,
        );
      });
    };

    try {
      await renderSelected('changes');
      const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

      await act(async () => {
        tabs()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      });
      expect(onSelect).toHaveBeenLastCalledWith('history');
      expect(popoutDoc.activeElement).toBe(tabs()[2]);

      await renderSelected('history');
      await act(async () => {
        tabs()[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      });
      expect(onSelect).toHaveBeenLastCalledWith('changes');
      expect(popoutDoc.activeElement).toBe(tabs()[0]);

      await renderSelected('changes');
      await act(async () => {
        tabs()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      });
      expect(onSelect).toHaveBeenLastCalledWith('pullRequest');
      expect(popoutDoc.activeElement).toBe(tabs()[1]);

      await renderSelected('pullRequest');
      await act(async () => {
        tabs()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      });
      expect(onSelect).toHaveBeenLastCalledWith('history');
      expect(popoutDoc.activeElement).toBe(tabs()[2]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
