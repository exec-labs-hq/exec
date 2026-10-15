import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useRepositoryFlowFeedback } from '../hooks/useRepositoryFlowFeedback.js';

test('a scoped recovery belongs to its message and dismissal removes both', async () => {
  let feedback!: ReturnType<typeof useRepositoryFlowFeedback>;
  const host = document.createElement('div');
  const root = createRoot(host);
  function Harness() { feedback = useRepositoryFlowFeedback(); return null; }
  await act(async () => root.render(<Harness />));
  try {
    const retry = vi.fn(async () => {});
    await act(async () => feedback.setRepositoryFlowFailure('Canvas could not be closed.', retry));
    expect(feedback.repositoryFlowError).toBe('Canvas could not be closed.');
    const scopedRetry = feedback.repositoryFlowRetry;
    expect(scopedRetry).toBeTypeOf('function');
    await act(async () => feedback.setRepositoryFlowError(current => current));
    expect(feedback.repositoryFlowRetry).toBe(scopedRetry);
    await act(async () => feedback.setRepositoryFlowError('Another action failed.'));
    expect(feedback.repositoryFlowRetry).toBeNull();
    await act(async () => scopedRetry?.());
    expect(feedback.repositoryFlowError).toBe('Another action failed.');
    expect(retry).toHaveBeenCalledOnce();
    await act(async () => feedback.setRepositoryFlowFailure('Canvas could not be closed.', retry));
    await act(async () => feedback.setRepositoryFlowError(null));
    expect(feedback.repositoryFlowError).toBeNull();
    expect(feedback.repositoryFlowRetry).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
