import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { orchestrationListActive, orchestrationThreadAgents } from '../api.js';
import type { RunView, WorkerView } from '../model/contracts.js';
import { on } from '../../../platform/tauri/events.js';

export interface OrchestrationContextValue {
  runsByThread: Map<string, RunView>;
  agentsByThread: Map<string, string[]>;
  nowMs: number;
  refresh: () => Promise<void>;
}

const OrchestrationContext = createContext<OrchestrationContextValue | null>(null);
const CLOCK_INTERVAL_MS = 30_000;

/** Shares authoritative delegation state between the Console's active surfaces. */
export function OrchestrationProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [runsByThread, setRunsByThread] = useState<Map<string, RunView>>(new Map());
  const [agentsByThread, setAgentsByThread] = useState<Map<string, string[]>>(new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const [runs, agents] = await Promise.all([orchestrationListActive(), orchestrationThreadAgents()]);
      if (current !== generation.current) return;
      setRunsByThread(new Map(runs.map((run) => [run.threadId, run])));
      setAgentsByThread(new Map(agents.map((entry) => [entry.threadId, entry.harnessIds])));
    } catch {
      // A failed refresh should keep the last snapshot.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listener = on('exec://orchestration-changed', () => void refresh());
    return () => { void listener.then((off) => off()); };
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const value = useMemo(
    () => ({ runsByThread, agentsByThread, nowMs, refresh }),
    [runsByThread, agentsByThread, nowMs, refresh],
  );
  return <OrchestrationContext.Provider value={value}>{children}</OrchestrationContext.Provider>;
}

export function useOrchestration(): OrchestrationContextValue {
  const value = useContext(OrchestrationContext);
  if (!value) throw new Error('useOrchestration must be used inside OrchestrationProvider');
  return value;
}

export function useThreadRun(threadId: string | null): RunView | null {
  const { runsByThread } = useOrchestration();
  if (!threadId) return null;
  return runsByThread.get(threadId) ?? null;
}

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
