import { useCallback, useEffect, useRef, useState } from 'react';

import type { ComposerDraftAck, ComposerDraftRequest } from '../model/draft-request.js';

export interface ComposerDraftRequestSlot {
  draftRequest: ComposerDraftRequest | null;
  postComposerDraftRequest: (input: { targetTabId: string; text: string }) => number;
  onDraftRequestHandled: (ack: ComposerDraftAck) => void;
}

interface Pending {
  request: ComposerDraftRequest;
  lifetimeKey: string;
}

/**
 * One pending prefill request. A newer request replaces it (the latest user action wins), its own
 * acknowledgement clears it, and it is dropped silently when the lifetime changes or when the scoped
 * prompt target is no longer the tab it names, so nothing can fill a draft the person did not aim at.
 */
export function useComposerDraftRequestSlot({ lifetimeKey, scopedTabId }: {
  lifetimeKey: string;
  scopedTabId: string | null;
}): ComposerDraftRequestSlot {
  const [pending, setPending] = useState<Pending | null>(null);
  const nextId = useRef(0);
  const latestKey = useRef(lifetimeKey);
  latestKey.current = lifetimeKey;
  const postComposerDraftRequest = useCallback((input: { targetTabId: string; text: string }): number => {
    nextId.current += 1;
    const id = nextId.current;
    setPending({ request: { id, ...input }, lifetimeKey: latestKey.current });
    return id;
  }, []);
  const onDraftRequestHandled = useCallback((ack: ComposerDraftAck): void => {
    setPending((current) => current?.request.id === ack.id ? null : current);
  }, []);
  useEffect(() => {
    if (pending && (pending.lifetimeKey !== lifetimeKey || pending.request.targetTabId !== scopedTabId)) setPending(null);
  }, [pending, lifetimeKey, scopedTabId]);
  const live = pending && pending.lifetimeKey === lifetimeKey && pending.request.targetTabId === scopedTabId ? pending : null;
  return { draftRequest: live?.request ?? null, postComposerDraftRequest, onDraftRequestHandled };
}
