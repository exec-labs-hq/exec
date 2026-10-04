import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DuplicateResolution } from '../components/DuplicateResolution.js';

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

describe('DuplicateResolution', () => {
  it('offers every explicit approval relation for a possible duplicate', async () => {
    const onResolve = vi.fn();
    await act(async () => {
      root.render(<DuplicateResolution targetTitle="Use pnpm" busy={false} onResolve={onResolve} />);
    });

    await act(async () => {
      Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Merge details'))?.click();
    });
    expect(onResolve).toHaveBeenCalledWith('adds_detail');
    expect(host.textContent).toContain('Replace memory');
    expect(host.textContent).toContain('Save separately');

    await act(async () => {
      Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Replace memory'))?.click();
      Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Save separately'))?.click();
    });
    expect(onResolve).toHaveBeenCalledWith('replaces');
    expect(onResolve).toHaveBeenCalledWith('new');
  });
});
