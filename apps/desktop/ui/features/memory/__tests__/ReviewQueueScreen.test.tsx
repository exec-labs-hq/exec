import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewQueueScreen } from '../screens/ReviewQueueScreen.js';
import type { MemoryCandidateRecord } from '../model/types.js';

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

describe('ReviewQueueScreen', () => {
  it.each(['suggested', 'processing'] as const)('places the project selector inside the Preview %s controls', async (view) => {
    await act(async () => {
      root.render(<ReviewQueueScreen
        candidates={[]}
        loading={false}
        view={view}
        projectSelector={<button type="button" aria-label="Select a preview project">All projects</button>}
        onOpenCandidate={vi.fn()}
        onViewMemories={vi.fn()}
      />);
    });

    const selector = host.querySelector('[aria-label="Select a preview project"]');
    const subview = host.querySelector('[role="radiogroup"]');
    expect(selector).not.toBeNull();
    expect(subview).not.toBeNull();
    expect(selector?.parentElement).toBe(subview?.parentElement?.parentElement);
  });

  it('renders quiet empty state when no proposals need review', async () => {
    const onViewMemories = vi.fn();
    await act(async () => {
      root.render(
        <ReviewQueueScreen
          candidates={[]}
          loading={false}
          onOpenCandidate={vi.fn()}
          onViewMemories={onViewMemories}
        />,
      );
    });

    expect(host.textContent).toContain('Nothing needs review');
    expect(host.textContent).toContain('View approved memories');

    const button = Array.from(host.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.includes('View approved memories'),
    );
    await act(async () => {
      button?.click();
    });
    expect(onViewMemories).toHaveBeenCalledOnce();
  });

  it('keeps the Preview subview switch compact', async () => {
    await act(async () => {
      root.render(<ReviewQueueScreen candidates={[]} loading={false} onOpenCandidate={vi.fn()} onViewMemories={vi.fn()} />);
    });

    expect(host.querySelector('[role="radiogroup"]')?.parentElement?.className).toContain('self-start');
  });

  it('renders pending candidate proposals and triggers onOpenCandidate', async () => {
    const onOpen = vi.fn();
    const candidates: MemoryCandidateRecord[] = [
      {
        id: 'c1',
        labels: ['failure fix'],
        applies_when: null,
        refs: [],
        scope_kind: 'project',
        scope_id: 'p1',
        title: 'Fix proxy in npm',
        body: 'Check proxy setup.',
        status: 'pending',
        origin: 'scan',
        confidence: 0.95,
        created_at: Date.now() - 60000,
        reviewed_at: null,
      },
    ];

    await act(async () => {
      root.render(
        <ReviewQueueScreen
          candidates={candidates}
          loading={false}
          onOpenCandidate={onOpen}
          onViewMemories={vi.fn()}
        />,
      );
    });

    expect(host.textContent).toContain('Needs review');
    expect(host.textContent).toContain('1 suggested lesson');
    expect(host.textContent).toContain('Fix proxy in npm');
    expect(host.textContent).not.toContain('Identified from a session pattern');
    expect(host.textContent).toContain('failure fix');

    const card = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Fix proxy in npm'),
    );
    await act(async () => {
      card?.click();
    });
    expect(onOpen).toHaveBeenCalledWith('c1');
  });

  it('gives legacy generic preference proposals a useful directive title', async () => {
    const candidates: MemoryCandidateRecord[] = [{
      id: 'c2', labels: ['preference'], applies_when: null, refs: [], scope_kind: 'project', scope_id: 'p1',
      title: 'User Correction Preference',
      body: 'Instruction: Use pnpm for this repository.', status: 'pending',
      origin: 'scan', confidence: 0.8, created_at: Date.now(), reviewed_at: null,
    }];

    await act(async () => {
      root.render(<ReviewQueueScreen candidates={candidates} loading={false} onOpenCandidate={vi.fn()} onViewMemories={vi.fn()} />);
    });

    expect(host.textContent).toContain('Use pnpm for this repository.');
    expect(host.textContent).not.toContain('User Correction Preference');
  });

  it('renders visible retryable error state when candidate loading fails, distinguishable from empty state', async () => {
    const onRetry = vi.fn();
    await act(async () => {
      root.render(
        <ReviewQueueScreen
          candidates={[]}
          loading={false}
          error="Network timeout reaching memory daemon"
          onRetry={onRetry}
          onOpenCandidate={vi.fn()}
          onViewMemories={vi.fn()}
        />,
      );
    });

    expect(host.textContent).toContain('Could not load review list');
    expect(host.textContent).toContain('Network timeout reaching memory daemon');
    expect(host.textContent).not.toContain('Nothing needs review');

    const retryButton = Array.from(host.querySelectorAll('button')).find(
      (btn) => btn.textContent?.includes('Retry'),
    );
    expect(retryButton).toBeDefined();
    await act(async () => {
      retryButton?.click();
    });
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders skeleton loader when loading without candidates', async () => {
    await act(async () => {
      root.render(
        <ReviewQueueScreen
          candidates={[]}
          loading={true}
          onOpenCandidate={vi.fn()}
          onViewMemories={vi.fn()}
        />,
      );
    });

    const skeleton = host.querySelector('[role="status"]');
    expect(skeleton).toBeDefined();
    expect(skeleton?.getAttribute('aria-label')).toBe('Loading content');
    expect(host.textContent).not.toContain('Nothing needs review');
    expect(host.textContent).not.toContain('Loading proposals...');
  });

  it('labels each project group with its own suggestion count', async () => {
    const candidate = (id: string, projectId: string): MemoryCandidateRecord => ({
      id, labels: [], refs: [], scope_kind: 'project', scope_id: projectId,
      title: id, body: 'Check the project setup.', status: 'pending',
      origin: 'scan', confidence: 0.9, created_at: 100,
    });
    await act(async () => {
      root.render(<ReviewQueueScreen
        candidates={[candidate('a1', 'a'), candidate('a2', 'a'), candidate('b1', 'b')]}
        projects={[
          { project_id: 'a', display_name: 'App', memory_count: 0, candidate_count: 2, trajectory_count: 0, processing_count: 0 },
          { project_id: 'b', display_name: 'Docs', memory_count: 0, candidate_count: 1, trajectory_count: 0, processing_count: 0 },
        ]}
        projectId={null}
        loading={false}
        onOpenCandidate={vi.fn()}
        onViewMemories={vi.fn()}
      />);
    });

    const groups = Array.from(host.querySelectorAll('section'));
    const app = groups.find((group) => group.querySelector('h2')?.textContent === 'App');
    const docs = groups.find((group) => group.querySelector('h2')?.textContent === 'Docs');
    expect(app?.textContent).toContain('2 suggested lessons');
    expect(docs?.textContent).toContain('1 suggested lesson');
  });
});
