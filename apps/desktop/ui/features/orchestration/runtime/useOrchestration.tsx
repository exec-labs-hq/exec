import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { orchestrationListActive } from '../api.js';
import type { RunView, WorkerView } from '../model/contracts.js';
import { selectedRunsPerThread } from '../model/run-selection.js';
import { orchestrationRunTree } from '../model/tree.js';
import { on } from '../../../platform/tauri/events.js';

export interface OrchestrationContextValue {
  runs?: RunView[];
  runsByThread: Map<string, RunView>;
  selectRun?: (threadId: string, runId: string) => void;
  nowMs: number;
  refresh: () => Promise<void>;
  dismissContextBar: (key: string) => void;
  isContextBarDismissed: (key: string) => boolean;
  /** The workspace whose agents panel was asked for, until that workspace opens it. */
  agentsPanelThreadId: string | null;
  requestAgentsPanel: (threadId: string) => void;
  clearAgentsPanelRequest: () => void;
}

const OrchestrationContext = createContext<OrchestrationContextValue | null>(null);

/**
 * The same context, exposed so a delegation surface can be rendered against a
 * fixed snapshot in a test without standing up the live provider.
 */
export const OrchestrationContextForTests = OrchestrationContext;
const CLOCK_INTERVAL_MS = 30_000;

/** Shares authoritative delegation state between the Console's active surfaces. */
export function OrchestrationProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [runs, setRuns] = useState<RunView[]>([]);
  const [selectedRunIds, setSelectedRunIds] = useState<ReadonlyMap<string, string>>(new Map());
  const runsByThread = useMemo(() => selectedRunsPerThread(runs, selectedRunIds), [runs, selectedRunIds]);
  const selectRun = useCallback((threadId: string, runId: string) => {
    setSelectedRunIds((current) => new Map(current).set(threadId, runId));
  }, []);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissedBarKeys, setDismissedBarKeys] = useState<Set<string>>(new Set());
  const [agentsPanelThreadId, setAgentsPanelThreadId] = useState<string | null>(null);
  const generation = useRef(0);

  const dismissContextBar = useCallback((key: string) => {
    setDismissedBarKeys((prev) => new Set(prev).add(key));
  }, []);

  const isContextBarDismissed = useCallback(
    (key: string): boolean => dismissedBarKeys.has(key),
    [dismissedBarKeys],
  );

  const clearAgentsPanelRequest = useCallback(() => setAgentsPanelThreadId(null), []);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const fetchedRuns = await orchestrationListActive();
      if (current !== generation.current) return;
      setRuns(fetchedRuns);

    } catch {
      // A failed refresh should keep the last snapshot.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listener = on('exec://orchestration-changed', () => void refresh());
    return () => { void listener.then((off) => off()).catch(() => undefined); };
  }, [refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const value = useMemo(
    () => ({
      runs,
      runsByThread,
      selectRun,
      nowMs,
      refresh,
      dismissContextBar,
      isContextBarDismissed,
      agentsPanelThreadId,
      requestAgentsPanel: setAgentsPanelThreadId,
      clearAgentsPanelRequest,
    }),
    [runs, runsByThread, selectRun, nowMs, refresh, dismissContextBar, isContextBarDismissed, agentsPanelThreadId, clearAgentsPanelRequest],
  );
  return <OrchestrationContext.Provider value={value}>{children}</OrchestrationContext.Provider>;
}

export function useOrchestration(): OrchestrationContextValue {
  const value = useContext(OrchestrationContext);
  if (!value) throw new Error('useOrchestration must be used inside OrchestrationProvider');
  return value;
}

export function useOptionalOrchestration(): OrchestrationContextValue | null {
  return useContext(OrchestrationContext);
}

export function useThreadRun(threadId: string | null): RunView | null {
  const { runsByThread } = useOrchestration();
  if (!threadId) return null;
  return runsByThread.get(threadId) ?? null;
}

export function useWorkerForConversation(
  conversationOrWorkerId: string | null,
): { run: RunView; worker: WorkerView } | null {
  const { runs = [], runsByThread } = useOrchestration();
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  return useMemo(() => {
    if (!conversationOrWorkerId) return null;
    for (const run of allRuns) {
      const worker = run.workers.find(
        (candidate) => candidate.conversationId === conversationOrWorkerId || candidate.id === conversationOrWorkerId,
      );
      if (worker) return { run, worker };
    }
    return null;
  }, [allRuns, conversationOrWorkerId]);
}

/**
 * The parent conversations that actually have delegated workers right now.
 *
 * Surfaces that decorate a conversation need this before they render anything,
 * so an ordinary chat never reserves room for a badge it will not draw.
 */
export function useDelegatingConversationIds(): ReadonlySet<string> {
  const { runs = [], runsByThread } = useOrchestration();
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  return useMemo(() => {
    const parents = new Set<string>();
    for (const run of allRuns) {
      const tree = orchestrationRunTree(run);
      if (tree) {
        for (const node of tree.nodesByWorkerId.values()) {
          if (node.role !== 'orchestrator' || node.children.length === 0) continue;
          const conversationId = node.parentWorkerId === null
            ? run.parentConversationId
            : node.worker.conversationId;
          if (conversationId) parents.add(conversationId);
        }
      } else if (run.workers.some((w) => w.role === 'worker')) {
        if (run.parentConversationId) parents.add(run.parentConversationId);
      }
    }
    return parents;
  }, [allRuns]);
}

export interface WorkerParentLink {
  parent: WorkerView;
  parentConversationId: string | null;
  run: RunView;
}

/**
 * Direct parent targets for visible worker tabs.
 *
 * This hook connects visible worker tabs to their durable parent orchestrators.
 */
export function useWorkerParentLinks(): ReadonlyMap<string, WorkerParentLink> {
  const { runs = [], runsByThread } = useOrchestration();
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  return useMemo(() => {
    const links = new Map<string, WorkerParentLink>();
    for (const run of allRuns) {
      const tree = orchestrationRunTree(run);
      if (!tree) {
        const rootWorker = run.workers.find((w) => w.role === 'orchestrator' || w.parentWorkerId === null);
        if (rootWorker) {
          for (const worker of run.workers) {
            if (worker.id === rootWorker.id) continue;
            const link: WorkerParentLink = {
              parent: rootWorker,
              parentConversationId: run.parentConversationId,
              run,
            };
            links.set(worker.id, link);
            if (worker.conversationId) links.set(worker.conversationId, link);
            links.set(worker.title, link);
          }
        }
        continue;
      }
      for (const node of tree.nodesByWorkerId.values()) {
        if (node.parentWorkerId === null) continue;
        const parent = tree.nodesByWorkerId.get(node.parentWorkerId);
        if (!parent) continue;
        const link: WorkerParentLink = {
          parent: parent.worker,
          parentConversationId: parent.parentWorkerId === null
            ? run.parentConversationId
            : parent.worker.conversationId,
          run,
        };
        links.set(node.worker.id, link);
        if (node.worker.conversationId) {
          links.set(node.worker.conversationId, link);
        }
        links.set(node.worker.title, link);
      }
    }
    return links;
  }, [allRuns]);
}

export function useRunForParent(conversationId: string | null): RunView | null {
  const { runs = [], runsByThread } = useOrchestration();
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  return useMemo(() => {
    if (!conversationId) return null;
    for (const run of allRuns) {
      if (run.parentConversationId === conversationId) return run;
    }
    return null;
  }, [allRuns, conversationId]);
}
