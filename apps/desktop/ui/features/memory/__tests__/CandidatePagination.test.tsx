import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCandidateReview } from '../runtime/useCandidateReview.js';

const mocks = vi.hoisted(() => ({ listCandidates: vi.fn() }));
vi.mock('../api/client.js', () => mocks);

let host: HTMLDivElement;
let root: Root;

function Probe() {
  const review = useCandidateReview({ projectId: 'project' });
  return <>
    <output>{review.candidates.map((candidate) => candidate.id).join(',')}</output>
    {review.hasMore && <button type="button" onClick={() => void review.loadMore()}>Load more</button>}
  </>;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listCandidates.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Review candidate pagination', () => {
  it('uses the next cursor and keeps previous suggestions visible', async () => {
    mocks.listCandidates
      .mockResolvedValueOnce({ candidates: [{ id: 'first' }], next_cursor: 'page-two' })
      .mockResolvedValueOnce({ candidates: [{ id: 'second' }], next_cursor: null });
    await act(async () => root.render(<Probe />));
    expect(host.querySelector('output')?.textContent).toBe('first');
    const button = host.querySelector('button');
    expect(button?.textContent).toBe('Load more');
    await act(async () => button?.click());
    expect(mocks.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'page-two' }));
    expect(host.querySelector('output')?.textContent).toBe('first,second');
  });
});
