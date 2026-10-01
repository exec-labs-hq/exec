import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStatusFilter } from '../components/MemoryStatusFilter.js';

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

describe('MemoryStatusFilter', () => {
  it('selects Active, Archived, and All with live counts', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <MemoryStatusFilter
          value="active"
          counts={{ active: 4, archived: 2, all: 6 }}
          onChange={onChange}
        />,
      );
    });

    expect(host.textContent).toContain('Active 4');
    expect(host.textContent).toContain('Archived 2');
    expect(host.textContent).toContain('All 6');
    expect(host.firstElementChild?.classList.contains('inline-flex')).toBe(true);
    const archived = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Archived'));
    await act(async () => archived?.click());
    expect(onChange).toHaveBeenCalledWith('archived');
  });
});
