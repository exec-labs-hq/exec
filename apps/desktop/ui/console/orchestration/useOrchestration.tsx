/**
 * The renderer's view of delegation.
 *
 * One fetch of every active run, shared by the sidebar card, the parent strip,
 * and the worker context strip, refreshed on the one native event that means
 * something changed. The snapshot is always authoritative and the event is only
 * a hint: a lost event costs a few seconds of staleness, never a wrong screen,
 * so nothing here applies a change optimistically from a payload.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as ipc from '../../shared/ipc.js';
import type { RunView, WorkerView } from '../../shared/orchestration-types.js';

interface OrchestrationContextValue {
  /** Every active or unacknowledged run, keyed by its worktree thread id. */
  runsByThread: Map<string, RunView>;
  /** The coding agents each worktree has used, keyed by thread id, so the
   *  sidebar can show a worktree's agents even with no active delegation. */
  agentsByThread: Map<string, string[]>;
  /** A monotonically advancing clock so elapsed labels stay live without each
   *  strip owning its own interval. */
  nowMs: number;
  refresh: () => Promise<void>;
}

const OrchestrationContext = createContext<OrchestrationContextValue | null>(null);

/** How often elapsed-time labels re-render. Coarse on purpose: a worker's age
 *  does not need per-second precision, and a slow tick keeps the tree quiet. */
const CLOCK_INTERVAL_MS = 30_000;

export function OrchestrationProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [runsByThread, setRunsByThread] = useState<Map<string, RunView>>(new Map());
  const [agentsByThread, setAgentsByThread] = useState<Map<string, string[]>>(new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const [runs, agents] = await Promise.all([
        ipc.orchestrationListActive(),
        ipc.orchestrationThreadAgents(),
      ]);
      if (current !== generation.current) return;
      setRunsByThread(new Map(runs.map((run) => [run.threadId, run])));
      setAgentsByThread(new Map(agents.map((entry) => [entry.threadId, entry.harnessIds])));
    } catch {
      // A failed read is not a reason to blank the tree: keep the last snapshot
      // and let the next event or clock tick retry.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listener = ipc.on('exec://orchestration-changed', () => void refresh());
    return () => {
      void listener.then((off) => off());
    };
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const value = useMemo(
    () => ({ runsByThread, agentsByThread, nowMs, refresh }),
    [runsByThread, agentsByThread, nowMs, refresh],
  );
  return (
    <OrchestrationContext.Provider value={value}>{children}</OrchestrationContext.Provider>
  );
}

export function useOrchestration(): OrchestrationContextValue {
  const value = useContext(OrchestrationContext);
  if (!value) {
    throw new Error('useOrchestration must be used inside OrchestrationProvider');
  }
  return value;
}

/** The run for one worktree, or null. A thin read over the shared snapshot. */
export function useThreadRun(threadId: string | null): RunView | null {
  const { runsByThread } = useOrchestration();
  if (!threadId) return null;
  return runsByThread.get(threadId) ?? null;
}

/** Find the run and worker a conversation belongs to, if it is a worker chat. */
export function useWorkerForConversation(
  conversationId: string | null,
): { run: RunView; worker: WorkerView } | null {
  const { runsByThread } = useOrchestration();
  return useMemo(() => {
    if (!conversationId) return null;
    for (const run of runsByThread.values()) {
      const worker = run.workers.find((candidate) => candidate.conversationId === conversationId);
      if (worker) return { run, worker };
    }
    return null;
  }, [runsByThread, conversationId]);
}

/** The run a conversation is the parent of, if it started any workers. */
export function useRunForParent(conversationId: string | null): RunView | null {
  const { runsByThread } = useOrchestration();
  return useMemo(() => {
    if (!conversationId) return null;
    for (const run of runsByThread.values()) {
      if (run.parentConversationId === conversationId) return run;
    }
    return null;
  }, [runsByThread, conversationId]);
}
