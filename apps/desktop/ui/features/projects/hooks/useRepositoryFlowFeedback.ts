import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

interface Failure {
  message: string;
  retry: (() => Promise<void>) | null;
}

/** Message and recovery stay together; a late retry cannot dismiss a newer failure. */
export function useRepositoryFlowFeedback() {
  const [failure, setFailure] = useState<Failure | null>(null);
  const setRepositoryFlowError: Dispatch<SetStateAction<string | null>> = useCallback(update => {
    setFailure(current => {
      const message = typeof update === 'function' ? update(current?.message ?? null) : update;
      if (typeof update === 'function' && message === current?.message) return current;
      return message === null ? null : { message, retry: null };
    });
  }, []);
  const setRepositoryFlowFailure = useCallback((message: string, retry: () => Promise<void>) => {
    const next: Failure = {
      message,
      retry: async () => {
        await retry();
        setFailure(current => current === next ? null : current);
      },
    };
    setFailure(next);
  }, []);
  return {
    repositoryFlowError: failure?.message ?? null,
    repositoryFlowRetry: failure?.retry ?? null,
    setRepositoryFlowError,
    setRepositoryFlowFailure,
  };
}
