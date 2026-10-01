import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryListSkeleton, MemoryDetailSkeleton } from '../components/MemoryListSkeleton.js';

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

describe('MemoryListSkeleton', () => {
  it('renders default number of rows and accessible status', async () => {
    await act(async () => {
      root.render(<MemoryListSkeleton rows={4} hasIcon={true} hasGroupTitle={true} />);
    });

    const statusEl = host.querySelector('[role="status"]');
    expect(statusEl).toBeDefined();
    expect(statusEl?.getAttribute('aria-label')).toBe('Loading content');
    expect(host.textContent).toContain('Loading content...');

    // 4 rows rendered inside the container
    const rows = host.querySelectorAll('.divide-y > div');
    expect(rows.length).toBe(4);
  });

  it('renders without group title and custom row count', async () => {
    await act(async () => {
      root.render(<MemoryListSkeleton rows={2} hasIcon={false} hasGroupTitle={false} />);
    });

    const rows = host.querySelectorAll('.divide-y > div');
    expect(rows.length).toBe(2);
  });
});

describe('MemoryDetailSkeleton', () => {
  it('renders detail layout and accessible role', async () => {
    await act(async () => {
      root.render(<MemoryDetailSkeleton />);
    });

    const statusEl = host.querySelector('[role="status"]');
    expect(statusEl).toBeDefined();
    expect(statusEl?.getAttribute('aria-label')).toBe('Loading session details');
    expect(host.textContent).toContain('Loading details...');
  });
});
