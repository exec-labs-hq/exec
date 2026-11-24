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
  it('places the project selector inside the Preview controls', async () => {
    await act(async () => {
      root.render(<ReviewQueueScreen
        candidates={[]}
        loading={false}
        projectSelector={<button type="button" aria-label="Select a preview project">All projects</button>}
        onOpenCandidate={vi.fn()}
        onViewMemories={vi.fn()}
        onViewChange={vi.fn()}
      />);
    });

    const selector = host.querySelector('[aria-label="Select a preview project"]');
    const subview = host.querySelector('[role="radiogroup"]');
    expect(selector).not.toBeNull();
    expect(subview).not.toBeNull();
    expect(selector?.parentElement).toBe(subview?.parentElement?.parentElement);
  });

  it('switches to Processing from the view switch', async () => {
    const onViewChange = vi.fn();
    await act(async () => {
      root.render(<ReviewQueueScreen
        candidates={[]}
        loading={false}
        onOpenCandidate={vi.fn()}
        onViewMemories={vi.fn()}
        onViewChange={onViewChange}
      />);
    });
    const processing = Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]')).find((radio) => radio.textContent === 'Processing');
    await act(async () => processing?.click());
    expect(onViewChange).toHaveBeenCalledWith('processing');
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
          onViewChange={vi.fn()}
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
      root.render(<ReviewQueueScreen candidates={[]} loading={false} onOpenCandidate={vi.fn()} onViewMemories={vi.fn()} onViewChange={vi.fn()} />);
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
        origin: 'scan', relation: 'new', confidence_level: 'high',
        confidence: 1,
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
          onViewChange={vi.fn()}
        />,
      );
    });

    expect(host.textContent).not.toContain('suggested lesson');
    expect(host.querySelector('section h2')?.textContent).toBe('Unnamed project');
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
          onViewChange={vi.fn()}
        />,
      );
    });

    expect(document.body.textContent).toContain('Could not load review list');
    expect(document.body.textContent).toContain('Network timeout reaching memory daemon');
    expect(host.textContent).toContain('Review list unavailable');
    expect(host.textContent).not.toContain('Nothing needs review');

    const retryButton = Array.from(host.querySelectorAll('button')).find(
      (btn) => btn.textContent?.includes('Try again'),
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
          onViewChange={vi.fn()}
        />,
      );
    });

    const skeleton = host.querySelector('[role="status"]');
    expect(skeleton).toBeDefined();
    expect(skeleton?.getAttribute('aria-label')).toBe('Loading content');
    expect(host.textContent).not.toContain('Nothing needs review');
    expect(host.textContent).not.toContain('Loading proposals...');
  });

  it('groups proposals into collapsible project sections with headings and counts', async () => {
    const candidate = (id: string, projectId: string): MemoryCandidateRecord => ({
      id, labels: [], refs: [], scope_kind: 'project', scope_id: projectId,
      title: id, body: 'Check the project setup.', status: 'pending',
      origin: 'scan', relation: 'new', confidence_level: 'high', confidence: 1, created_at: 100,
    });
    const project = (project_id: string, display_name: string) =>
      ({ project_id, display_name, memory_count: 0, candidate_count: 1, trajectory_count: 0, processing_count: 0 });
    const allCandidates = [candidate('a1', 'proj_aaaaaaaa11'), candidate('a2', 'proj_bbbbbbbb22'), candidate('b1', 'proj_cccccccc33')];
    const show = (projectId: string | null, list = allCandidates) => act(async () => {
      root.render(<ReviewQueueScreen
        candidates={list}
        projects={[project('proj_aaaaaaaa11', 'vox'), project('proj_bbbbbbbb22', 'vox'), project('proj_cccccccc33', 'Docs')]}
        projectId={projectId}
        loading={false}
        onOpenCandidate={vi.fn()}
        onViewMemories={vi.fn()}
        onViewChange={vi.fn()}
      />);
    });

    await show(null);
    const headings = Array.from(host.querySelectorAll('section h2')).map((h2) => h2.textContent);
    expect(headings).toEqual(['vox', 'Docs']);
    expect(host.textContent).not.toMatch(/suggested lessons?|ID [0-9a-f]{8}/);

    const counts = Array.from(host.querySelectorAll('section span.rounded-pill')).map((span) => span.textContent);
    expect(counts).toEqual(['2', '1']);

    await show('proj_aaaaaaaa11', [candidate('a1', 'proj_aaaaaaaa11'), candidate('a2', 'proj_bbbbbbbb22')]);
    const filteredHeadings = Array.from(host.querySelectorAll('section h2')).map((h2) => h2.textContent);
    expect(filteredHeadings).toEqual(['vox']);
  });
});
