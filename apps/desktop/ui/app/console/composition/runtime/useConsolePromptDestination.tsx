import { useCallback, useEffect, useRef, useState } from 'react';
import { BotProjectPicker, type TaskOpenOutcome } from '../../../../features/tasks/public.js';
import type { ComposerWorkspaceDraft, ComposerWorkspaceSelector, HarnessComposerProps } from '../../../../features/conversations/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

type Target = { kind: 'bot'; id: string } | { kind: 'home'; id: string } | { kind: 'new' };
interface Pending { id: number; account: object; target: Target; draft: ComposerWorkspaceDraft }

/** Explicit prompt navigation carries the unsent draft; Voice retains its independent selection. */
export function useConsolePromptDestination({ root, shell, workspace, openTask }: {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  openTask: ((id: string) => Promise<TaskOpenOutcome>) | undefined;
}) {
  const accountId = root.currentUser?.id ?? null;
  const account = useRef({ id: accountId });
  if (account.current.id !== accountId) account.current = { id: accountId };
  const owner = account.current;
  const mounted = useRef(true);
  const sequence = useRef(0);
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setPending(null); }, [accountId]);
  const stage = (target: Target, draft: ComposerWorkspaceDraft): void => {
    if (account.current !== owner || !mounted.current) return;
    // Other composer-prefill requests use positive IDs; transfers must not collide with them.
    setPending({ id: --sequence.current, account: owner, target,
      draft: { text: draft.text, attachments: [...draft.attachments] } });
  };
  const selectedBotId = root.routeState.isLive ? root.taskRuntimeState.activeTaskConversationId : null;
  const selectedProjectId = root.routeState.isLive && !selectedBotId ? workspace.activeRepository?.id ?? null
    : !root.routeState.isLive ? root.homeDraft.homeRepositoryId : null;
  const workspaceSelector: ComposerWorkspaceSelector = context => (
    <BotProjectPicker {...context} bots={root.taskRuntimeState.taskState.tasks} projects={root.workspace.repositories}
      accountId={accountId}
      selectedBotId={selectedBotId} selectedProjectId={selectedProjectId}
      hasMoreBots={root.taskRuntimeState.taskState.nextCursor !== null}
      onLoadMoreBots={() => { void root.taskRuntimeState.loadMoreTasks(); }}
      onChooseBot={id => {
        if (id === selectedBotId) return;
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
  const target = pending?.target;
  const visible = pending?.account === owner && target && (target.kind === 'bot'
    ? root.routeState.isLive && selectedBotId === target.id
    : target.kind === 'home' && !root.routeState.isLive && root.homeDraft.homeRepositoryId === target.id);
  const onHandled = useCallback((ack: { id: number }) => {
    setPending(current => current?.id === ack.id && current.account === account.current ? null : current);
  }, []);
  const handoff: Pick<HarnessComposerProps, 'draftRequest' | 'draftContextId' | 'onDraftRequestHandled' | 'focusRequest'> | undefined = visible && pending
    ? { draftContextId: target?.kind === 'bot' ? target.id : 'home',
      focusRequest: pending.draft.text.trim() || pending.draft.attachments.length > 0 ? pending.id : undefined,
      draftRequest: { id: pending.id, targetTabId: target?.kind === 'bot' ? target.id : 'home',
        ...pending.draft, replace: true }, onDraftRequestHandled: onHandled }
    : undefined;
  const created = useCallback((id: string) => {
    setPending(current => current?.account === account.current && current.target.kind === 'new'
      ? { ...current, target: { kind: 'bot', id } } : current);
  }, []);
  return { workspaceSelector, handoff, created };
}
