import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import { emptyWorkspaceTabs } from "../../../entities/workspace-tab/model/state.js";
import { nameChatFromFirstMessage } from "../../../entities/workspace-tab/model/chat-tabs.js";
import { openPlanTab } from "../../../entities/workspace-tab/model/plan-tabs.js";
import type { WorkspaceTabsState } from "../../../entities/workspace-tab/model/state.js";
import type { Thread, Workspace } from "../../../entities/workspace/model/workspace.js";
import type { ConversationListItem } from "../../../entities/harness/model/conversation.js";
import type { SessionReadyResult } from "../../../../../../packages/core/src/harness-host/protocol.js";
import { errorMessage, type OperationSnapshot } from "../../../platform/tauri/operations.js";
import {
  admitPlanImplementation,
  ImplementationWorkspaceUnavailableError,
  PlanImplementationAlreadyRunningError,
} from "./implementation-admission.js";
import { buildPlanImplementationPrompt, type PlanImplementationRequest } from "../model/implementation.js";
import { planMatchesRepository } from "../model/repository-match.js";
import type { PlanBaseDrift } from "../model/projector.js";

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type BoundSession = { id: string; harnessId: string; modelId: string | null };

interface PlanImplementationPorts {
  workspace: { value: Workspace; setValue: Setter<Workspace> };
  tabs: {
    current: { current: WorkspaceTabsState };
    byThread: { current: Record<string, WorkspaceTabsState> };
    setCurrent: Setter<WorkspaceTabsState>;
  };
  projects: {
    releaseUnusableWorktree: (planId: string) => Promise<boolean>;
    getImplementationWorktree: (planId: string) => Promise<{ threadId: string } | null>;
    loadWorkspace: () => Promise<Workspace>;
    startThreadWorktree: (repositoryId: string, title: string) => Promise<OperationSnapshot<Thread>>;
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  conversations: {
    listCurrent: (threadId: string) => Promise<ConversationListItem[]>;
    createSession: (threadId: string, harnessId: string, modelId: string) => Promise<SessionReadyResult>;
    sendFirstRequest: (sessionId: string, prompt: string) => Promise<unknown>;
    closeSession: (sessionId: string) => Promise<unknown>;
    readyBySession: { current: Record<string, SessionReadyResult> };
  };
  platform: {
    claimWorktree: (planId: string, threadId: string, revisionId: string) => Promise<unknown>;
    materializeSnapshot: (planId: string, slug: string, revisionId: string, path: string, body: string) => Promise<unknown>;
    prepareTaskDeclaration: (slug: string, path: string) => Promise<unknown>;
    planBaseDrift: (planId: string) => Promise<PlanBaseDrift | null>;
  };
  navigation: {
    openThreadWorkspace: (threadId: string, fresh?: boolean, boundSession?: BoundSession) => void;
    setPlanBaseDrift: Setter<{ threadId: string; plannedCommit: string; currentCommit: string } | null>;
    setPlanWorkWake: Setter<number>;
  };
  feedback: { repositoryFlowBusy: boolean; setBusy: Setter<boolean> };
}

/** Runs a confirmed plan in one durable implementation worktree at a time. */
export function usePlanImplementation(ports: PlanImplementationPorts) {
  const implementationStartingRef = useRef(false);
  const startPlanImplementation = useCallback(async (request: PlanImplementationRequest): Promise<void> => {
    if (implementationStartingRef.current || ports.feedback.repositoryFlowBusy) {
      throw new Error("Another workspace action is already in progress.");
    }
    if (!request.confirmedPlanRevisionId || !request.confirmedPlanBody.trim()) {
      throw new Error("Confirm this plan before running it.");
    }
    implementationStartingRef.current = true;
    ports.feedback.setBusy(true);
    try {
      try {
        const admission = await admitPlanImplementation(request, {
          resolveExistingWorktree: async (planId): Promise<Thread | null | "unavailable"> => {
            await ports.projects.releaseUnusableWorktree(planId);
            const saved = await ports.projects.getImplementationWorktree(planId);
            if (!saved) return null;
            const visible = ports.workspace.value.threads.find((thread) => thread.id === saved.threadId);
            if (visible) return visible;
            const refreshed = await ports.projects.loadWorkspace();
            const recovered = refreshed.threads.find((thread) => thread.id === saved.threadId);
            if (!recovered) return "unavailable";
            ports.workspace.setValue(refreshed);
            return recovered;
          },
          createWorktree: async (): Promise<Thread> => {
            const matchingRepositories = ports.workspace.value.repositories.filter(
              (repository) => planMatchesRepository(request.plan, repository),
            );
            if (matchingRepositories.length !== 1) {
              throw new Error("Open this plan's repository in Exec, then try again.");
            }
            const thread = await ports.projects.runOperation(
              await ports.projects.startThreadWorktree(matchingRepositories[0]!.id, request.plan.title),
            );
            ports.workspace.setValue((current) => ({ ...current, threads: [thread, ...current.threads] }));
            return thread;
          },
          // This native query returns only sessions from the current Harness
          // Host epoch, so every returned row is live by definition.
          hasActiveSession: async (thread): Promise<boolean> =>
            (await ports.conversations.listCurrent(thread.id)).length > 0,
          claimWorktree: async (thread, revisionId): Promise<void> => {
            await ports.platform.claimWorktree(request.plan.id, thread.id, revisionId);
          },
          materializeSnapshot: async (thread, revisionId, body): Promise<void> => {
            await ports.platform.materializeSnapshot(request.plan.id, request.plan.slug, revisionId, thread.worktreePath, body);
          },
          prepareTaskDeclaration: async (thread): Promise<void> => {
            await ports.platform.prepareTaskDeclaration(request.plan.slug, thread.worktreePath);
          },
          createSession: async (thread) => {
            const ready = await ports.conversations.createSession(thread.id, request.harnessId, request.modelId);
            ports.conversations.readyBySession.current[ready.binding.sessionId] = ready;
            return { id: ready.binding.sessionId, harnessId: ready.binding.harnessId, modelId: ready.binding.modelId };
          },
          sendFirstRequest: async (session, prompt): Promise<void> => {
            await ports.conversations.sendFirstRequest(session.id, prompt);
          },
          closeSession: async (sessionId): Promise<void> => {
            delete ports.conversations.readyBySession.current[sessionId];
            await ports.conversations.closeSession(sessionId);
          },
          openWorkspace: (thread, session, { fresh }): void => {
            let tabs = fresh ? emptyWorkspaceTabs() : ports.tabs.byThread.current[thread.id] ?? emptyWorkspaceTabs();
            for (const tab of ports.tabs.current.current.tabs.filter((current) => current.kind === "plan")) {
              tabs = openPlanTab(tabs, { planId: tab.planId, title: tab.title });
            }
            tabs = openPlanTab(tabs, { planId: request.plan.id, title: request.plan.title });
            ports.tabs.byThread.current[thread.id] = tabs;
            ports.navigation.openThreadWorkspace(thread.id, false, session);
          },
          nameWorkspaceChat: (sessionId, title): void => {
            ports.tabs.setCurrent((current) => nameChatFromFirstMessage(current, sessionId, title));
          },
          buildPrompt: buildPlanImplementationPrompt,
        });
        const drift = await ports.platform.planBaseDrift(request.plan.id).catch(() => null);
        ports.navigation.setPlanBaseDrift(drift ? { threadId: admission.thread.id, ...drift } : null);
      } catch (error) {
        if (error instanceof ImplementationWorkspaceUnavailableError) {
          throw new Error("The existing implementation workspace could not be recovered. Restore or archive it, then try again.");
        }
        if (error instanceof PlanImplementationAlreadyRunningError) {
          throw new Error("This plan already has an agent working on it. Open its workspace, or stop that agent first.");
        }
        throw error;
      }
    } finally {
      implementationStartingRef.current = false;
      ports.feedback.setBusy(false);
      ports.navigation.setPlanWorkWake((token) => token + 1);
    }
  }, [ports]);
  return { startPlanImplementation };
}
