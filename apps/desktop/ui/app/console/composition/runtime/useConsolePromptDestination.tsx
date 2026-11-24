import { useCallback, useEffect, useRef, useState } from 'react';
import { BotProjectPicker, type TaskOpenOutcome, type TaskComposerRuntimeProps } from '../../../../features/tasks/public.js';
import { resolveHomeDestination } from '../../../../features/home/public.js';
import type { ComposerDraftAck, ComposerWorkspaceDraft, ComposerWorkspaceSelector } from '../../../../features/conversations/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

type Target = { kind: 'bot'; id: string } | { kind: 'home'; id: string } | { kind: 'new' };
interface Account { id: string | null }
interface Delivery { opening: boolean; finish: (applied: boolean) => void }
interface Pending { id: number; account: Account; target: Target; draft: ComposerWorkspaceDraft; delivery?: Delivery }
interface Surface { live: boolean; home: boolean; activeBotId: string | null; homeBotId: string | null; homeProjectId: string | null }

const HANDOFF_TIMEOUT_MS = 45_000;

function matchesSurface(target: Target, surface: Surface) {
  return target.kind === 'bot' ? surface.live && surface.activeBotId === target.id
    : target.kind === 'home' && surface.home && surface.homeProjectId === target.id;
}

function atSource(request: Pending, surface: Surface) {
  return request.delivery?.opening && request.target.kind === 'bot'
    && surface.home && surface.homeBotId === request.target.id;
}

/** Explicit prompt navigation carries the unsent draft; Voice retains its independent selection. */
export function useConsolePromptDestination({ root, shell, workspace, openTask }: {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  openTask: ((id: string, keepOpening?: () => boolean) => Promise<TaskOpenOutcome>) | undefined;
}) {
  const accountId = root.currentUser?.id ?? null;
  const account = useRef<Account>({ id: accountId });
  if (account.current.id !== accountId) account.current = { id: accountId };
  const owner = account.current;
  const mounted = useRef(true);
  const sequence = useRef(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const retire = useCallback((request: Pending, applied = false) => {
    if (pendingRef.current !== request) return;
    pendingRef.current = null;
    request.delivery?.finish(applied);
    setPending(null);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const request = pendingRef.current;
      pendingRef.current = null;
      request?.delivery?.finish(false);
    };
  }, []);

  const stage = (target: Target, draft: ComposerWorkspaceDraft, delivery?: Delivery): Pending | null => {
    if (account.current !== owner || !mounted.current) return null;
    if (pendingRef.current) retire(pendingRef.current);
    // Positive request IDs belong to the ordinary composer prefill slot.
    const request: Pending = { id: --sequence.current, account: owner, target, delivery,
      draft: { text: draft.text, attachments: [...draft.attachments] } };
    pendingRef.current = request;
    if (!delivery?.opening) setPending(request);
    return request;
  };
  const home = resolveHomeDestination({
    repositories: root.workspace.repositories,
    repositoriesLoaded: shell.workspaceLoaded,
    bots: root.taskRuntimeState.taskState.tasks,
    botsLoaded: root.taskRuntimeState.taskState.loaded,
    repositoryId: root.homeDraft.homeRepositoryId,
    botId: root.homeDraft.homeBotId,
  });
  const surface: Surface = {
    live: root.routeState.isLive,
    home: root.routeState.isHome,
    activeBotId: root.taskRuntimeState.activeTaskConversationId,
    homeBotId: home.kind === 'bot' ? home.id : null,
    homeProjectId: root.homeDraft.homeRepositoryId,
  };
  const currentSurface = useRef(surface);
  currentSurface.current = surface;
  const activeBot = root.taskRuntimeState.activeTaskConversationRef;
  useEffect(() => {
    const request = pendingRef.current;
    if (request && (request.account !== owner || (request.delivery
      && !atSource(request, currentSurface.current) && !matchesSurface(request.target, currentSurface.current)))) {
      retire(request);
    }
  }, [owner, retire, surface.live, surface.home, surface.activeBotId, surface.homeBotId]);
  const selectedBotId = surface.live ? surface.activeBotId : surface.homeBotId;
  const selectedProjectId = root.routeState.isLive && !selectedBotId ? workspace.activeRepository?.id ?? null
    : !root.routeState.isLive && home.kind === 'project' ? home.id : null;
  const workspaceSelector: ComposerWorkspaceSelector = context => (
    <BotProjectPicker {...context} bots={root.taskRuntimeState.taskState.tasks} projects={root.workspace.repositories}
      accountId={accountId}
      selectedBotId={selectedBotId} selectedProjectId={selectedProjectId}
      hasMoreBots={root.taskRuntimeState.taskState.nextCursor !== null}
      onLoadMoreBots={() => { void root.taskRuntimeState.loadMoreTasks(); }}
      onChooseBot={id => {
        if (id === selectedBotId) return;
        // On Home the bot is only the destination; nothing opens until a prompt is sent.
        if (!root.routeState.isLive) { root.homeDraft.chooseHomeBot(id); return; }
        void openTask?.(id).then(outcome => {
          if (outcome === 'opened' && root.taskRuntimeState.activeTaskConversationRef.current === id) stage({ kind: 'bot', id }, context.getDraft());
        });
      }}
      onChooseProject={id => {
        if (id === selectedProjectId) return;
        const intent = shell.captureExplicitThreadAction();
        void shell.confirmLeave().then(allowed => {
          if (!allowed || !intent.current() || account.current !== owner || !mounted.current) return;
          stage({ kind: 'home', id }, context.getDraft());
          root.homeDraft.prepareRepositoryWork(id);
          shell.navigateAfterLeaveConfirmed('home');
        });
      }}
      onCreating={() => stage({ kind: 'new' }, context.draft)} />
  );
  /** The source keeps its draft until the selected bot's composer owns it. */
  const sendToBot = (id: string, draft: ComposerWorkspaceDraft): Promise<boolean> => {
    if (!accountId || !openTask || !surface.home || surface.homeBotId !== id) return Promise.resolve(false);
    return new Promise(resolve => {
      const request = stage({ kind: 'bot', id }, draft, {
        opening: true,
        finish: applied => { clearTimeout(timeout); resolve(applied); },
      });
      if (!request) { resolve(false); return; }
      const timeout = setTimeout(() => retire(request), HANDOFF_TIMEOUT_MS);
      const keepOpening = () => pendingRef.current === request && account.current === request.account && mounted.current
        && (atSource(request, currentSurface.current) || matchesSurface(request.target, currentSurface.current));
      void openTask(id, keepOpening).then(outcome => {
        if (!keepOpening() || outcome !== 'opened' || activeBot.current !== id) { retire(request); return; }
        request.delivery!.opening = false;
        setPending(request);
      }, () => retire(request));
    });
  };
  const onHandled = useCallback((ack: ComposerDraftAck) => {
    const request = pendingRef.current;
    if (!request || request.id !== ack.id) return;
    const target = request.target;
    const applied = request.account === account.current && ack.status === 'applied'
      && matchesSurface(target, currentSurface.current)
      && (target.kind !== 'bot' || activeBot.current === target.id);
    retire(request, applied);
    if (applied && request.delivery) return 'submit' as const;
  }, [activeBot, retire]);
  const visible = pending?.account === owner && matchesSurface(pending.target, surface);
  const targetId = pending?.target.kind === 'bot' ? pending.target.id : 'home';
  const handoff = visible && pending ? {
    accountId,
    layout: pending.target.kind === 'bot' ? 'docked' : 'home',
    focusRequest: pending.draft.text.trim() || pending.draft.attachments.length > 0 ? pending.id : undefined,
    draftRequest: { id: pending.id, targetTabId: targetId, ...pending.draft, replace: true },
    onDraftRequestHandled: onHandled,
  } satisfies TaskComposerRuntimeProps['promptHandoff'] : undefined;
  const created = useCallback((id: string) => {
    const request = pendingRef.current;
    if (request?.account !== account.current || request.target.kind !== 'new') return;
    const next: Pending = { ...request, target: { kind: 'bot', id } };
    pendingRef.current = next;
    setPending(next);
  }, []);
  return { workspaceSelector, handoff, created, home, sendToBot };
}
