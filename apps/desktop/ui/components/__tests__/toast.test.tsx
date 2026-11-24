import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../AppTheme.js';
import {
  onToastDispatchedForTest,
  safeToastText,
  showErrorToast,
  showInfoToast,
  useExecToast,
} from '../toast.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Exec Toast infrastructure', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('sanitizes control characters, em-dashes, and raw object strings', () => {
    expect(safeToastText('Could not save — try\nagain')).toBe('Could not save - try again');
    expect(safeToastText('[object Object]', 'Custom fallback')).toBe('Custom fallback');
    expect(safeToastText('   ', 'Custom fallback')).toBe('Custom fallback');
    expect(safeToastText('a'.repeat(250)).length).toBeLessThanOrEqual(220);
  });

  it('renders unified ExecToastCard inside ThemeProvider with seamless bottom actions and no divider', async () => {
    const observed: Array<{ type: 'error' | 'info'; body: string; uniqueID: string }> = [];
    const off = onToastDispatchedForTest((entry) => observed.push(entry));
    const retry = vi.fn().mockResolvedValue(undefined);
    let hookApi: ReturnType<typeof useExecToast> | null = null;

    function Probe(): React.JSX.Element {
      hookApi = useExecToast();
      return <div>ready</div>;
    }

    try {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <Probe />
          </ThemeProvider>,
        );
      });

      await act(async () => {
        showErrorToast("Couldn't copy to clipboard. Try again.", {
          uniqueID: 'test:copy',
          action: { label: 'Try again', onClick: retry },
        });
        hookApi?.info('Saved changes', 'test:saved');
      });

      expect(observed.map(({ type, body, uniqueID }) => ({ type, body, uniqueID }))).toEqual([
        { type: 'error', body: "Couldn't copy to clipboard. Try again.", uniqueID: 'test:copy' },
        { type: 'info', body: 'Saved changes', uniqueID: 'test:saved' },
      ]);

      const errorCard = document.body.querySelector<HTMLElement>('[data-exec-toast="error"]');
      expect(errorCard).not.toBeNull();
      expect(errorCard?.querySelector('.border-t')).toBeNull();
      expect(document.body.textContent).toContain("Couldn't copy to clipboard. Try again.");
      expect(document.body.textContent).toContain('Saved changes');
      expect(document.querySelector('[data-astryx-toast-fallback]')).toBeNull();

      const retryBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
      expect(retryBtn).toBeDefined();
      await act(async () => {
        retryBtn?.click();
      });
      expect(retry).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('omits the toast viewport when withLayers is false (companion window)', async () => {
    await act(async () => {
      root.render(
        <ThemeProvider withLayers={false}>
          <div>pill</div>
        </ThemeProvider>,
      );
    });
    expect(host.querySelector('[popover="manual"]')).toBeNull();
    expect(() => showInfoToast('Ignored while unmounted')).not.toThrow();
  });
});
