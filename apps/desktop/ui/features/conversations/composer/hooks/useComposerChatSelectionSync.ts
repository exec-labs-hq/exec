import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

type Setter = Dispatch<SetStateAction<string | null>>;

/** Park the chat's selected/armed model while a document or Canvas uses the same composer. */
export function useComposerChatSelectionSync({
  activeConversationId, activeHarnessId, activeModelId, scopedTarget, armed,
  pickedHarnessId, modelId, syncedHarnessRef, syncedModelRef,
  setPickedHarnessId, setModelId, clearSwitches,
}: {
  activeConversationId: string | null;
  activeHarnessId: string | null;
  activeModelId: string | null;
  scopedTarget: boolean;
  armed: boolean;
  pickedHarnessId: string | null;
  modelId: string | null;
  syncedHarnessRef: MutableRefObject<string | null>;
  syncedModelRef: MutableRefObject<string | null>;
  setPickedHarnessId: Setter;
  setModelId: Setter;
  clearSwitches: () => void;
}) {
  const previousConversation = useRef(activeConversationId);
  const parked = useRef<{ harness: string | null; model: string | null; syncedHarness: string | null; syncedModel: string | null } | null>(null);
  const clearRef = useRef(clearSwitches);
  clearRef.current = clearSwitches;
  // Read only when parking. As effect dependencies they would re-run the sync on every pick and undo it.
  const selection = useRef({ harness: pickedHarnessId, model: modelId });
  selection.current = { harness: pickedHarnessId, model: modelId };
  useEffect(() => {
    if (scopedTarget) {
      parked.current ??= { harness: selection.current.harness, model: selection.current.model, syncedHarness: syncedHarnessRef.current, syncedModel: syncedModelRef.current };
      return;
    }
    if (parked.current) {
      setPickedHarnessId(parked.current.harness);
      setModelId(parked.current.model);
      syncedHarnessRef.current = parked.current.syncedHarness;
      syncedModelRef.current = parked.current.syncedModel;
      parked.current = null;
    }
    const conversationChanged = activeConversationId !== previousConversation.current;
    previousConversation.current = activeConversationId;
    if (conversationChanged) {
      setPickedHarnessId(activeHarnessId);
      setModelId(activeModelId);
      syncedHarnessRef.current = activeHarnessId;
      syncedModelRef.current = activeModelId;
      clearRef.current();
      return;
    }
    if (armed) return;
    if (activeHarnessId !== syncedHarnessRef.current) {
      syncedHarnessRef.current = activeHarnessId;
      setPickedHarnessId(activeHarnessId);
    }
    if (activeModelId !== syncedModelRef.current) {
      syncedModelRef.current = activeModelId;
      setModelId(activeModelId);
    }
  }, [activeConversationId, activeHarnessId, activeModelId, armed, scopedTarget,
    setModelId, setPickedHarnessId, syncedHarnessRef, syncedModelRef]);
}
