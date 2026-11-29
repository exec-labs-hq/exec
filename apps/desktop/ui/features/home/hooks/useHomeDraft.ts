import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

import type { PromptPastedTextAttachment } from '../../conversations/composer/attachments/public.js';
import type { HomeWorkMode } from '../../conversations/composer/model/contracts.js';
import type { TerminalPromptAgent } from '../../terminal/public.js';
import type { HomeAgentSelection, HomeLoopDraft } from './useHomeEntryFlow.js';
import { extractHostIdFromId, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { setSharedHomeHostId, useSharedHomeHostId } from '../model/home-host-selection.js';

export interface HomeDraft {
  clearLoopDraftOutsideNewRoute: (route: string) => void;
  homeAgent: HomeAgentSelection;
  homeComposerFocusRequest: number;
  homeBotId: string | null;
  homeHostId: string;
  homeRepositoryId: string | null;
  homeTerminalAgent: TerminalPromptAgent | null;
  homeWorkMode: HomeWorkMode;
  loopDraft: HomeLoopDraft | null;
  pendingComposerPastedText: readonly PromptPastedTextAttachment[];
  pendingComposerText: string;
  chooseHomeBot: (botId: string) => void;
  prepareRepositoryWork: (repositoryId: string) => void;
  seedPendingComposerDraft: (
    text: string,
    pastedText: readonly PromptPastedTextAttachment[],
  ) => void;
  setHomeAgent: Dispatch<SetStateAction<HomeAgentSelection>>;
  setHomeComposerFocusRequest: Dispatch<SetStateAction<number>>;
  setHomeHostId: (hostId: string) => void;
  setHomeRepositoryId: Dispatch<SetStateAction<string | null>>;
  setHomeTerminalAgent: Dispatch<SetStateAction<TerminalPromptAgent | null>>;
  setHomeWorkMode: Dispatch<SetStateAction<HomeWorkMode>>;
  startLoopDraft: (draft: HomeLoopDraft) => void;
  takePendingComposerPastedText: (attachments: readonly PromptPastedTextAttachment[]) => void;
  takePendingComposerText: (text: string) => void;
}

/** Owns Home's choices and one-shot handoffs without starting work itself. */
export function useHomeDraft(): HomeDraft {
  const [homeRepositoryId, setHomeRepositoryId] = useState<string | null>(null);
  const [homeBotId, setHomeBotId] = useState<string | null>(null);
  const homeHostId = useSharedHomeHostId();
  const [homeComposerFocusRequest, setHomeComposerFocusRequest] = useState(0);
  const [homeAgent, setHomeAgent] = useState<HomeAgentSelection>({
    harnessId: null,
    modelId: null,
  });
  const [homeWorkMode, setHomeWorkMode] = useState<HomeWorkMode>('plan');
  const [loopDraft, setLoopDraft] = useState<HomeLoopDraft | null>(null);
  const [homeTerminalAgent, setHomeTerminalAgent] = useState<TerminalPromptAgent | null>(null);
  const [pendingComposerText, setPendingComposerText] = useState('');
  const [pendingComposerPastedText, setPendingComposerPastedText] = useState<
    PromptPastedTextAttachment[]
  >([]);

  const setHomeHostId = useCallback((hostId: string): void => {
    setSharedHomeHostId(hostId);
    setHomeRepositoryId((current) => {
      if (!current) return null;
      return extractHostIdFromId(current) === hostId ? current : null;
    });
    if (isRemoteHostId(hostId)) {
      setHomeBotId(null);
    }
  }, []);
  const chooseHomeBot = useCallback((botId: string): void => {
    setHomeBotId(botId);
    setHomeRepositoryId(null);
    setSharedHomeHostId('local');
    setHomeComposerFocusRequest((request) => request + 1);
  }, []);
  const prepareRepositoryWork = useCallback((repositoryId: string): void => {
    setSharedHomeHostId(extractHostIdFromId(repositoryId));
    setHomeRepositoryId(repositoryId);
    setHomeWorkMode('plan');
    setHomeComposerFocusRequest((request) => request + 1);
  }, []);
  const startLoopDraft = useCallback((draft: HomeLoopDraft): void => {
    setLoopDraft(draft);
  }, []);
  const clearLoopDraftOutsideNewRoute = useCallback((route: string): void => {
    if (route !== 'loop-new') setLoopDraft((current) => current ? null : current);
  }, []);
  const seedPendingComposerDraft = useCallback((
    text: string,
    pastedText: readonly PromptPastedTextAttachment[],
  ): void => {
    setPendingComposerText(text);
    setPendingComposerPastedText([...pastedText]);
  }, []);
  const takePendingComposerText = useCallback((text: string): void => {
    setPendingComposerText((current) => current === text ? '' : current);
  }, []);
  const takePendingComposerPastedText = useCallback((
    attachments: readonly PromptPastedTextAttachment[],
  ): void => {
    setPendingComposerPastedText((current) => current === attachments ? [] : current);
  }, []);

  return {
    clearLoopDraftOutsideNewRoute,
    chooseHomeBot,
    homeAgent,
    homeBotId,
    homeComposerFocusRequest,
    homeHostId,
    homeRepositoryId,
    homeTerminalAgent,
    homeWorkMode,
    loopDraft,
    pendingComposerPastedText,
    pendingComposerText,
    prepareRepositoryWork,
    seedPendingComposerDraft,
    setHomeAgent,
    setHomeComposerFocusRequest,
    setHomeHostId,
    setHomeRepositoryId,
    setHomeTerminalAgent,
    setHomeWorkMode,
    startLoopDraft,
    takePendingComposerPastedText,
    takePendingComposerText,
  };
}
