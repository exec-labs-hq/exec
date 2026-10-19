import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CandidateDetailHeader } from '../components/CandidateDetailHeader.js';
import { CandidateReviewCard } from '../components/CandidateReviewCard.js';
import { confidenceRank, isLowConfidence } from '../model/candidate-confidence.js';
import { ReviewQueueScreen } from '../screens/ReviewQueueScreen.js';
import type { ConfidenceLevel, MemoryCandidateRecord, ProjectSummary } from '../model/types.js';

const candidate = (id: string, level: ConfidenceLevel): MemoryCandidateRecord => ({
  id, scope_kind: 'project', scope_id: 'p1', title: `Lesson ${id}`, body: 'Do the thing.', labels: [], refs: [],
  status: 'pending', origin: 'scan', relation: 'new', confidence: 0.5, confidence_level: level, created_at: Date.now(),
});

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? '';
/** The High, Medium or Low chip inside an element, ignoring other chips such as "New". */
const levelTag = (el: Element | null | undefined) => Array.from(el?.querySelectorAll('span.inline-flex') ?? [])
  .map((chip) => chip.textContent ?? '').find((label) => /^(High|Medium|Low)$/.test(label));
const toggle = () => Array.from(host.querySelectorAll('button')).find((b) => b.getAttribute('aria-controls') !== null);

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

const queue = (candidates: MemoryCandidateRecord[], extra: { hasMore?: boolean } = {}) => act(async () => {
  root.render(<ReviewQueueScreen
    candidates={candidates}
    projectId="p1"
    loading={false}
    hasMore={extra.hasMore}
    onLoadMore={vi.fn()}
    onOpenCandidate={vi.fn()}
    onViewMemories={vi.fn()}
    onViewChange={vi.fn()}
  />);
});

describe('what the server says about confidence', () => {
  it('is low only when the server says low', () => {
    expect(isLowConfidence(candidate('a', 'low'))).toBe(true);
    expect(isLowConfidence(candidate('a', 'medium'))).toBe(false);
    expect(isLowConfidence(candidate('a', 'high'))).toBe(false);
  });

  it('ranks high before medium', () => {
    expect(confidenceRank(candidate('a', 'high'))).toBeLessThan(confidenceRank(candidate('b', 'medium')));
  });
});

describe('Confidence token on the review header', () => {
  it.each([
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
  ] as const)('shows %s as "%s" and no other level', async (level, label) => {
    await act(async () => root.render(<CandidateDetailHeader candidate={candidate('a', level)} onBack={vi.fn()} />));
    const token = host.querySelector('header span.inline-flex');
    expect(token?.textContent).toBe(label);
    expect(text()).not.toContain('confidence');
  });

  it('is not shown on a row that opts out, such as inside the Low section', async () => {
    await act(async () => root.render(<CandidateReviewCard candidate={candidate('a', 'low')} showLevel={false} onClick={vi.fn()} />));
    expect(text()).not.toMatch(/\b(High|Medium|Low)\b/);
  });
});

describe('Level on each row of the list', () => {
  it.each([['high', 'High'], ['medium', 'Medium']] as const)('tags a %s row as "%s"', async (level, label) => {
    await act(async () => root.render(<CandidateReviewCard candidate={candidate('a', level)} onClick={vi.fn()} />));
    expect(levelTag(host.querySelector('button'))).toBe(label);
  });

  it('tells high from medium in the queue, and leaves the Low section to its own title', async () => {
    await queue([candidate('h', 'high'), candidate('m', 'medium'), candidate('l', 'low')]);
    const tagOf = (title: string) => levelTag(Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(title)));
    expect(tagOf('Lesson h')).toBe('High');
    expect(tagOf('Lesson m')).toBe('Medium');
    await act(async () => toggle()?.click());
    expect(tagOf('Lesson l')).toBeUndefined();
  });
});

describe('Review queue', () => {
  it('lists high before medium and tucks low ones behind a count', async () => {
    await queue([candidate('mid', 'medium'), candidate('top-1', 'high'), candidate('low-1', 'low'), candidate('top-2', 'high'), candidate('low-2', 'low')]);
    const order = ['top-1', 'top-2', 'mid'].map((id) => text().indexOf(`Lesson ${id}`));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text()).not.toContain('Lesson low-1');
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle()?.textContent).toContain('2');
  });

  it('keeps the order it was given within a band', async () => {
    await queue([candidate('b', 'high'), candidate('a', 'high')]);
    expect(text().indexOf('Lesson b')).toBeLessThan(text().indexOf('Lesson a'));
  });

  it('reveals every low lesson on request and hides them again', async () => {
    await queue([candidate('high', 'high'), candidate('low-1', 'low'), candidate('low-2', 'low')]);
    await act(async () => toggle()?.click());
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(text()).toContain('Lesson low-1');
    expect(text()).toContain('Lesson low-2');
    await act(async () => toggle()?.click());
    expect(text()).not.toContain('Lesson low-1');
  });

  it('adds no section when nothing is low', async () => {
    await queue([candidate('a', 'high'), candidate('b', 'medium')]);
    expect(toggle()).toBeUndefined();
    expect(text()).toContain('Lesson b');
  });

  it('still lists low lessons when nothing else is waiting', async () => {
    await queue([candidate('low', 'low')]);
    expect(text()).not.toContain('Nothing needs review');
    expect(text()).toContain('Only Low lessons are waiting.');
    expect(toggle()?.textContent).toMatch(/^Low/);
    expect(toggle()?.textContent).not.toContain('confidence');
    expect(text()).not.toContain('confidence');
  });

  it('says the low count is a lower bound while more pages remain', async () => {
    await queue([candidate('low', 'low')], { hasMore: true });
    expect(toggle()?.textContent).toContain('1+');
  });
});

describe('Low rows across projects', () => {
  const projects = [
    { project_id: 'p1', display_name: 'Vox' },
    { project_id: 'p2', display_name: 'Atlas' },
  ] as ProjectSummary[];
  const lowIn = (id: string, scope: string) => ({ ...candidate(id, 'low'), scope_id: scope });
  const allProjects = (candidates: MemoryCandidateRecord[]) => act(async () => {
    root.render(<ReviewQueueScreen
      candidates={candidates} projects={projects} projectId={null} loading={false}
      onOpenCandidate={vi.fn()} onViewMemories={vi.fn()} onViewChange={vi.fn()}
    />);
  });
  const rows = () => host.querySelectorAll('#' + CSS.escape(toggle()!.getAttribute('aria-controls')!) + ' > button');

  it('names each lesson\'s project on its own row, in one continuous list', async () => {
    await allProjects([lowIn('a', 'p1'), lowIn('b', 'p2'), lowIn('c', 'p1')]);
    await act(async () => toggle()?.click());
    const list = rows();
    expect(list).toHaveLength(3);
    expect(Array.from(list).map((row) => /Vox|Atlas/.exec(row.textContent ?? '')?.[0])).toEqual(['Vox', 'Atlas', 'Vox']);
  });

  it('adds no project name when the queue is already one project', async () => {
    await queue([candidate('low', 'low')]);
    await act(async () => toggle()?.click());
    expect(text()).not.toContain('Vox');
    expect(rows()).toHaveLength(1);
  });
});

describe('Data the screen does not recognise', () => {
  const odd = (id: string, patch: Record<string, unknown>) => ({ ...candidate(id, 'high'), ...patch }) as MemoryCandidateRecord;

  it('leaves out the level token instead of failing when the level is unknown or missing', async () => {
    for (const level of ['surprising', undefined, null]) {
      await act(async () => root.render(<CandidateDetailHeader candidate={odd('a', { confidence_level: level })} onBack={vi.fn()} />));
      expect(text()).toContain('Review suggested lesson');
      expect(levelTag(host)).toBeUndefined();
    }
  });

  it('leaves out the relation chip instead of failing when the relation is unknown or missing', async () => {
    for (const relation of ['surprising', undefined, null]) {
      await act(async () => root.render(<CandidateReviewCard candidate={odd('a', { relation })} onClick={vi.fn()} />));
      expect(text()).toContain('Lesson a');
    }
  });

  it('still lists a lesson with an unknown level in the main queue', async () => {
    await queue([odd('x', { confidence_level: 'surprising' }), candidate('low', 'low')]);
    expect(text()).toContain('Lesson x');
    expect(text()).not.toContain('Lesson low');
  });
});
