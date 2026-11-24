import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppTheme } from '../AppTheme.js';
import { LazySurfaceBoundary, lazyWithRetry, PaneLoadingFallback } from '../LazySurface.js';
import { onToastDispatchedForTest } from '../toast.js';

describe('LazySurfaceBoundary + lazyWithRetry', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('can show just a spinner while keeping the loading announcement', async () => {
    await act(async () => root.render(<PaneLoadingFallback label="Loading canvas" visuallyHidden />));
    expect(host.querySelectorAll('[role="status"][aria-label="Loading canvas"]')).toHaveLength(1);
    expect(host.textContent).toBe('');
  });

  it('renders geometry-stable fallback while pending, recovers via Try again after chunk failure, and resets on resetKeys', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    let resolveFirst!: (mod: { default: ({ text }: { text: string }) => React.JSX.Element }) => void;
    const PendingSurface = lazyWithRetry<{ text: string }>(() =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );

    await act(async () => {
      root.render(
        <AppTheme>
          <LazySurfaceBoundary
            resetKeys={['tab-1']}
            fallback={<PaneLoadingFallback label="Loading editor" />}
          >
            <PendingSurface text="First load" />
          </LazySurfaceBoundary>
        </AppTheme>,
      );
    });

    expect(host.textContent).toContain('Loading editor');

    await act(async () => {
      resolveFirst({
        default: ({ text }: { text: string }) => <div data-testid="loaded-surface">{text}</div>,
      });
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="loaded-surface"]')?.textContent).toBe('First load');

    // Rejection -> recovery on Try again while preserving surrounding draft state.
    let retryAttempts = 0;
    const RecoverableSurface = lazyWithRetry<{ label: string }>(() => {
      retryAttempts += 1;
      if (retryAttempts === 1) {
        return Promise.reject(new Error('first chunk attempt failed'));
      }
      return Promise.resolve({
        default: ({ label }: { label: string }) => <div data-testid="recovered">{label}</div>,
      });
    });

    const toasts: string[] = [];
    const off = onToastDispatchedForTest((event) => toasts.push(event.body));
    try {
      await act(async () => {
        root.render(
          <AppTheme>
            <div data-testid="parent-draft">unsaved-draft-preserved</div>
            <LazySurfaceBoundary
              resetKeys={['doc-a']}
              fallback={<PaneLoadingFallback label="Loading pane" />}
            >
              <RecoverableSurface label="Recovered content" />
            </LazySurfaceBoundary>
          </AppTheme>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const placeholder = host.querySelector('[role="region"][aria-label="Unavailable panel"]');
      expect(placeholder).not.toBeNull();
      expect(placeholder?.querySelector('[role="alert"]')).toBeNull();
      expect(host.querySelector('.astryx-toast[role="alert"]')?.textContent).toContain(
        'This panel ran into a problem. Try again.',
      );
      expect(toasts).toContain('This panel ran into a problem. Try again.');
      expect(host.querySelector('[data-testid="parent-draft"]')?.textContent).toBe(
        'unsaved-draft-preserved',
      );

      const retryButton = [...host.querySelectorAll('button')].find(
        (btn) => btn.textContent?.trim() === 'Try again',
      );
      expect(retryButton).toBeDefined();

      await act(async () => {
        retryButton!.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(host.querySelector('[data-testid="recovered"]')?.textContent).toBe('Recovered content');
      expect(retryAttempts).toBe(2);

      // Verify resetKeys length/value change clears a render error automatically.
      const CrashOnce = ({ fail }: { fail: boolean }): React.JSX.Element => {
        if (fail) throw new Error('boom');
        return <div data-testid="clean-after-key-change">ok</div>;
      };

      await act(async () => {
        root.render(
          <AppTheme>
            <LazySurfaceBoundary resetKeys={['k1']} fallback={null}>
              <CrashOnce fail={true} />
            </LazySurfaceBoundary>
          </AppTheme>,
        );
      });
      expect(host.querySelector('[role="region"][aria-label="Unavailable panel"]')).not.toBeNull();

      await act(async () => {
        root.render(
          <AppTheme>
            <LazySurfaceBoundary resetKeys={['k1', 'k2']} fallback={null}>
              <CrashOnce fail={false} />
            </LazySurfaceBoundary>
          </AppTheme>,
        );
      });
      expect(host.querySelector('[data-testid="clean-after-key-change"]')?.textContent).toBe('ok');
    } finally {
      off();
    }
  });
});
