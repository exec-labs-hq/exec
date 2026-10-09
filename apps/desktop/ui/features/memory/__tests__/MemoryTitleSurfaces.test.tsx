import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import { MarkdownPreview } from '../../workspace/public.js';
import { getMemory } from '../api/client.js';
import { CandidateReviewCard } from '../components/CandidateReviewCard.js';
import { CandidateDraftForm } from '../components/CandidateDraftForm.js';
import { MemoryRow } from '../components/MemoryRow.js';
import { MemoryDetailScreen } from '../screens/MemoryDetailScreen.js';
import type { MemoryCandidateRecord, MemoryRecord } from '../model/types.js';

vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../api/client.js', () => ({ getMemory: vi.fn(), archiveMemory: vi.fn(), restoreMemory: vi.fn(),
  updateMemory: vi.fn(), submitMemoryFeedback: vi.fn() }));

const title = 'Find `apps/desktop/ui/` with **care**';
const candidate: MemoryCandidateRecord = {
  id: 'candidate', title, body: 'Check the app files.', labels: [], refs: [], scope_kind: 'project',
  scope_id: 'project-a', status: 'pending', origin: 'scan', confidence_level: 'high', relation: 'new', confidence: 1, created_at: 100,
};
const memory: MemoryRecord = {
  id: 'memory', title, body: 'Check the app files.', labels: [], refs: [], scope_kind: 'project',
  scope_id: 'project-a', status: 'active', revision: 1, confirmed_count: 0,
  created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0, created_at: 100, updated_at: 100,
};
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
  vi.clearAllMocks();
});

it.each(['candidate', 'saved'] as const)('renders inline Markdown in the %s list title and preserves its open action', async (surface) => {
  const onOpen = vi.fn();
  await act(async () => root.render(surface === 'candidate'
    ? <CandidateReviewCard candidate={candidate} onClick={onOpen} />
    : <MemoryRow memory={memory} onOpen={onOpen} onArchive={vi.fn()} onRestore={vi.fn()} />));
  const heading = host.querySelector('h3')!;
  expect(heading.querySelector('code')?.textContent).toBe('apps/desktop/ui/');
  expect(heading.querySelector('strong')?.textContent).toBe('care');
  expect(heading.textContent).toBe('Find apps/desktop/ui/ with care');
  expect(heading.querySelector('article,p,div,pre,ul,ol')).toBeNull();
  await act(async () => heading.closest('button')!.click());
  expect(onOpen).toHaveBeenCalledOnce();
});

it.each(['candidate', 'saved'] as const)('keeps %s titles inert and escapes raw HTML', async (surface) => {
  const unsafe = '`code` [docs](https://example.invalid) ![diagram](https://example.invalid/image.png) <img src=x onerror=alert(1)>';
  const onOpen = vi.fn();
  await act(async () => root.render(surface === 'candidate'
    ? <CandidateReviewCard candidate={{ ...candidate, title: unsafe }} onClick={onOpen} />
    : <MemoryRow memory={{ ...memory, title: unsafe }} onOpen={onOpen} onArchive={vi.fn()} onRestore={vi.fn()} />));
  const heading = host.querySelector('h3')!;
  expect(heading.querySelector('code')?.textContent).toBe('code');
  expect(heading.querySelector('a,img,button,input,article,p,div,pre,ul,ol')).toBeNull();
  expect(heading.textContent).toContain('docs diagram');
  expect(heading.textContent).toContain('<img src=x onerror=alert(1)>');
  await act(async () => heading.closest('button')!.click());
  expect(onOpen).toHaveBeenCalledOnce();
  expect(openExternalUrl).not.toHaveBeenCalled();
});

it('renders the saved detail heading with the same inline code', async () => {
  vi.mocked(getMemory).mockResolvedValue({ memory, evidence: [], events: [] });
  await act(async () => root.render(<MemoryDetailScreen memoryId="memory" projectId="project-a" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  expect(host.querySelector('h1 code')?.textContent).toBe('apps/desktop/ui/');
  expect(host.querySelector('h1 article,h1 p,h1 a,h1 img')).toBeNull();
});

it('renders an existing memory title in the suggestion save action', async () => {
  await act(async () => root.render(<CandidateDraftForm candidate={{ ...candidate, relation: 'adds_detail' }}
    targetTitle="Use `pnpm`" title={title} body={candidate.body} scope="project"
    projectId="project-a" projects={[]} onTitleChange={vi.fn()} onBodyChange={vi.fn()}
    onScopeChange={vi.fn()} onProjectChange={vi.fn()} />));
  const detail = [...host.querySelectorAll('p')].find((node) => node.textContent?.startsWith('Existing memory:'))!;
  expect(detail.querySelector('code')?.textContent).toBe('pnpm');
});

it('uses parsed code delimiters and preserves an unmatched delimiter as literal text', async () => {
  await act(async () => root.render(<CandidateReviewCard candidate={{ ...candidate,
    title: 'Use ``path`segment`` and leave `unfinished' }} onClick={vi.fn()} />));
  const heading = host.querySelector('h3')!;
  expect(heading.querySelector('code')?.textContent).toBe('path`segment');
  expect(heading.textContent).toContain('`unfinished');
});

it('renders auto-links and unsafe link labels without clickable destinations', async () => {
  await act(async () => root.render(<CandidateReviewCard candidate={{ ...candidate,
    title: 'See <https://example.invalid> and [run](javascript:alert(1))' }} onClick={vi.fn()} />));
  const heading = host.querySelector('h3')!;
  expect(heading.textContent).toBe('See https://example.invalid and run');
  expect(heading.querySelector('a,img')).toBeNull();
});

it('preserves live navigation and images in ordinary document bodies', async () => {
  await act(async () => root.render(<MarkdownPreview content="[docs](https://example.invalid) ![diagram](https://example.invalid/image.png)" />));
  expect(host.querySelector('img')?.getAttribute('src')).toBe('https://example.invalid/image.png');
  await act(async () => host.querySelector<HTMLAnchorElement>('a')!.click());
  expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.invalid');
});
