import { useCallback, useRef } from 'react';

/** Delivery retries of the same checked operation retain its receipt identity. */
export function useMemoryWriteIntent(): (payload: unknown) => string {
  const intents = useRef(new Map<string, string>());
  return useCallback((payload: unknown) => {
    const signature = JSON.stringify(payload);
    const previous = intents.current.get(signature);
    if (previous) return previous;
    const id = crypto.randomUUID();
    if (intents.current.size >= 32) intents.current.clear();
    intents.current.set(signature, id);
    return id;
  }, []);
}
