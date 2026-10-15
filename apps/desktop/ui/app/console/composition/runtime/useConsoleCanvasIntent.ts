import { useEffect, useRef, useState } from 'react';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useCanvasPromptIntent, type CanvasComposerContext } from '../../../../features/studio/public.js';

type Explicit = Parameters<CanvasComposerContext['setExplicit']>;

/**
 * Right-click prompt intents for any Canvas tab, using the one dock owner. Pinning changes the prompt
 * target on the next render, so explicit chips and placement wait for that render and are applied only if
 * the requested tab really became the target; otherwise they are dropped, never applied to another tab.
 */
export function useConsoleCanvasIntent({ promptCanvasId, setExplicit, pinCanvas, requestFocus, postDraft }: {
  promptCanvasId: string | null;
  setExplicit: CanvasComposerContext['setExplicit'];
  pinCanvas: (tabId: string) => void;
  requestFocus: () => void;
  postDraft: (request: { targetTabId: string; text: string }) => void;
}): (tab: CanvasWorkspaceTab, intent: Parameters<ReturnType<typeof useCanvasPromptIntent>>[1]) => ReturnType<ReturnType<typeof useCanvasPromptIntent>> {
  const [pending, setPending] = useState<{ tabId: string; nodeIds: Explicit[0]; placement: Explicit[1] } | null>(null);
  const latest = useRef({ promptCanvasId, setExplicit });
  latest.current = { promptCanvasId, setExplicit };
  useEffect(() => {
    if (!pending) return;
    if (latest.current.promptCanvasId === pending.tabId) latest.current.setExplicit(pending.nodeIds, pending.placement);
    setPending(null);
  }, [pending]);
  return useCanvasPromptIntent({
    pinCanvas, requestFocus, postDraft,
    setExplicit: (tabId, nodeIds, placement) => setPending({ tabId, nodeIds, placement }),
  });
}
