import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryPage } from '../screens/MemoryPage.js';

vi.mock('../runtime/useMemoryProject.js', () => ({
  useMemoryProject: () => ({ projectId: null, projects: [], loading: false, error: null, selectProject: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('../runtime/useCandidateReview.js', () => ({
  useCandidateReview: () => ({ candidates: [], pendingCount: 0, loading: false, loadingMore: false, hasMore: false, error: null,
    refresh: vi.fn(), loadMore: vi.fn(), approve: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock('../runtime/useProcessing.js', () => ({
  useProcessing: () => ({ status: null, loading: false, error: null, process: vi.fn(), retry: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock('../runtime/useSources.js', () => ({
  useSources: () => ({ sources: [], toggleSource: vi.fn(), setContentLevel: vi.fn(), purgeSource: vi.fn(), setupMcp: vi.fn(), syncSource: vi.fn() }),
}));
vi.mock('../screens/MemorySearchScreen.js', () => ({ MemorySearchScreen: ({ projectSelector }: { projectSelector?: ReactNode }) => <div>{projectSelector}</div> }));
vi.mock('../screens/ReviewQueueScreen.js', () => ({ ReviewQueueScreen: ({ projectSelector }: { projectSelector?: ReactNode }) => <div>{projectSelector}</div> }));
vi.mock('../screens/TrajectoryListScreen.js', () => ({ TrajectoryListScreen: ({ projectSelector }: { projectSelector?: ReactNode }) => <div>{projectSelector}</div> }));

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

describe('MemoryPage layout', () => {
  it.each([
    ['memory', 'memories'],
    ['memory:review', 'review'],
    ['memory:review:processing', 'review'],
    ['memory:trajectories', 'trajectories'],
  ])('renders the selector only inside the %s tab panel', async (route, tab) => {
    await act(async () => root.render(<MemoryPage route={route} onNavigate={vi.fn()} />));

    const header = host.querySelector('header');
    const panel = host.querySelector('[role="tabpanel"]');
    expect(header?.querySelector('[aria-haspopup="listbox"]')).toBeNull();
    expect(panel?.querySelectorAll('[aria-haspopup="listbox"]')).toHaveLength(1);
    expect(panel?.getAttribute('aria-labelledby')).toBe(`memory-tab-${tab}`);
    expect(header?.textContent).not.toMatch(/processing|project/i);
  });
});
