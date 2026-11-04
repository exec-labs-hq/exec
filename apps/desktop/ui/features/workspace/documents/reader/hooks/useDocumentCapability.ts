import { useCallback, useEffect, useRef, useState } from 'react';

import { closeDocument, openDocument, type PersonalDocumentIdentity } from '../../../../../platform/tauri/documents.js';
import { formatFromPath, noticeReasonFor } from '../model/format.js';
import type { DocumentOpenState } from '../model/contracts.js';

/** Owns one opaque document capability for the current reader pane. */
export function useDocumentCapability(path: string, personal?: PersonalDocumentIdentity): {
  state: DocumentOpenState;
  reload: () => void;
} {
  const [state, setState] = useState<DocumentOpenState>({ phase: 'opening' });
  // Bumped by `Try again`, which is what makes retry a genuinely new attempt
  // rather than a re-render of the same failed one.
  const [attempt, setAttempt] = useState(0);
  // Held in a ref as well as in state so cleanup can close the capability
  // without depending on the state value it captured, which may be stale.
  const openCapability = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'opening' });

    void (personal ? openDocument(path, undefined, personal) : openDocument(path)).then(
      (source) => {
        if (cancelled) {
          // The pane moved on while this was in flight. Nothing else knows this
          // capability exists, so this is its only chance to be closed.
          void closeDocument(source.capabilityId);
          return;
        }
        openCapability.current = source.capabilityId;
        setState({ phase: 'open', source });
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({ phase: 'notice', reason: noticeReasonFor(error), format: formatFromPath(path) });
      },
    );

    return () => {
      cancelled = true;
      const capabilityId = openCapability.current;
      openCapability.current = null;
      // Released after the viewer below has unmounted and torn down its own
      // transport, because React runs child cleanup before parent cleanup.
      if (capabilityId) void closeDocument(capabilityId);
    };
  }, [path, attempt, personal?.thread_id, personal?.resource_id]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, reload };
}
