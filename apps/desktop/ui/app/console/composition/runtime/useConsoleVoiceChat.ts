import { useLayoutEffect, useMemo, useRef } from 'react';

import { currentModelEffort } from '../../../../features/conversations/model-effort-public.js';
import { withBrief, type VoiceAdmission, type VoiceChatTarget, type VoiceDestination } from '../../../../features/voice/public.js';

type Submit = (
  text: string, pasted: readonly { text: string }[], display: string, ready: VoiceChatTarget['ready'], effort: string | null,
) => Promise<void>;

/** Keep the Editor chat selected until the person explicitly chooses a different Voice target. */
export function useConsoleVoiceChat(
  target: VoiceChatTarget | null | undefined,
  accountId: string | null,
  submit: Submit,
  selectionRevision: number,
) {
  const chat = target?.accountId === accountId && target.selectionRevision === selectionRevision ? target : null;
  const current = useRef<VoiceChatTarget | null>(null);
  useLayoutEffect(() => {
    current.current = chat;
    return () => { current.current = null; };
  }, [chat]);
  return useMemo(() => {
    if (!chat) return null;

    const { ready } = chat;
    const { sessionId, harnessId, modelId } = ready.binding;
    const destination = {
      kind: 'project', repositoryId: chat.repositoryId, repositoryName: chat.repositoryName,
    } satisfies VoiceDestination;
    const model = modelId ? ready.models.find(item => item.id === modelId)
      : ready.models.find(item => item.isDefault) ?? ready.models[0];
    const admit = async (text: string, note?: string, spoken = true): Promise<VoiceAdmission> => {
      if (current.current !== chat) throw new Error('This video call has ended.');
      return {
        sessionId,
        submit: async () => {
          if (current.current !== chat) throw new Error('This video call has ended.');
          const prompt = spoken ? withBrief(text, note) : text;
          await submit([chat.context, '---', prompt].join('\n\n'), [], text, ready, currentModelEffort(model));
        },
      };
    };
    return { sessionId, destination, agent: { harnessId, modelId: modelId ?? model?.id ?? null }, admit };
  }, [chat, submit]);
}
