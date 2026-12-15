import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { resumeHarnessSession } from '../../../platform/tauri/harness/sessions.js';

type ManagedConversationReady = Awaited<ReturnType<typeof resumeHarnessSession>>;
type ConversationResumeState = 'resuming' | 'failed';

interface UseManagedConversationResumeOptions {
  harnessReadyByConversation: MutableRefObject<Record<string, ManagedConversationReady>>;
  pendingHarnessResumeByConversation: MutableRefObject<
    Record<string, Promise<ManagedConversationReady> | undefined>
  >;
  setConversationResumeStates: Dispatch<SetStateAction<Record<string, ConversationResumeState>>>;
}

/** Reattaches one saved conversation while sharing its in-flight native resume. */
export function useManagedConversationResume({
  harnessReadyByConversation,
  pendingHarnessResumeByConversation,
  setConversationResumeStates,
}: UseManagedConversationResumeOptions): {
  resumeManagedConversation: (conversationId: string) => Promise<ManagedConversationReady>;
} {
  const resumeManagedConversation = useCallback((conversationId: string): Promise<ManagedConversationReady> => {
    const pending = pendingHarnessResumeByConversation.current[conversationId];
    if (pending) return pending;

    setConversationResumeStates((current) => ({ ...current, [conversationId]: 'resuming' }));
    let resume: Promise<ManagedConversationReady>;
    resume = Promise.resolve()
      .then(() => resumeHarnessSession(conversationId))
      .then((ready) => {
        if (pendingHarnessResumeByConversation.current[conversationId] === resume) {
          harnessReadyByConversation.current[conversationId] = ready;
          setConversationResumeStates((current) => {
            const next = { ...current };
            delete next[conversationId];
            return next;
          });
        }
        return ready;
      })
      .catch((error: unknown) => {
        if (pendingHarnessResumeByConversation.current[conversationId] === resume) {
          delete harnessReadyByConversation.current[conversationId];
          setConversationResumeStates((current) => ({ ...current, [conversationId]: 'failed' }));
        }
        throw error;
      })
      .finally(() => {
        if (pendingHarnessResumeByConversation.current[conversationId] === resume) {
          delete pendingHarnessResumeByConversation.current[conversationId];
        }
      });
    pendingHarnessResumeByConversation.current[conversationId] = resume;
    return resume;
  }, [harnessReadyByConversation, pendingHarnessResumeByConversation, setConversationResumeStates]);

  return { resumeManagedConversation };
}
