/**
 * The renderer's view of Loops.
 *
 * One fetch, shared by every Loop surface, refreshed on the native events that
 * mean something changed. The snapshot is always authoritative and the events
 * are only hints: a lost event costs a few seconds of staleness, never a wrong
 * screen, which is why nothing here tries to apply a change optimistically from
 * an event payload.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as ipc from "../../shared/ipc.js";
import type { LoopRun, LoopView, LoopWorkspaceEntry } from "../../shared/loop-types.js";

export type LoopsStatus = "loading" | "ready" | "error";

interface LoopsContextValue {
  loops: LoopView[];
  /** Run-backed workspaces, keyed by thread id, so the Project tree can label a
   *  workspace it already knows about without a second lookup per row. */
  workspaces: Map<string, LoopWorkspaceEntry>;
  status: LoopsStatus;
  refresh: () => Promise<void>;
}

const LoopsContext = createContext<LoopsContextValue | null>(null);

export function LoopsProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [loops, setLoops] = useState<LoopView[]>([]);
  const [workspaces, setWorkspaces] = useState<Map<string, LoopWorkspaceEntry>>(new Map());
  const [status, setStatus] = useState<LoopsStatus>("loading");
  // A refresh in flight while another is requested must not resolve out of
  // order and show an older snapshot.
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      // Runs waiting on a person are not fetched here any more: they are
      // notifications, and the inbox is the one place that counts them. Two
      // fetchers would be two answers to a number a person sees twice.
      const [nextLoops, nextWorkspaces] = await Promise.all([
        ipc.loopList(),
        ipc.loopWorkspaceList(),
      ]);
      if (current !== generation.current) return;
      setLoops(nextLoops);
      setWorkspaces(new Map(nextWorkspaces.map((entry) => [entry.threadId, entry])));
      setStatus("ready");
    } catch {
      if (current !== generation.current) return;
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listeners = [
      ipc.on("exec://loops-changed", () => void refresh()),
      ipc.on("exec://loop-run-changed", () => void refresh()),
    ];
    return () => {
      for (const listener of listeners) void listener.then((off) => off());
    };
  }, [refresh]);

  const value = useMemo(
    () => ({ loops, workspaces, status, refresh }),
    [loops, workspaces, status, refresh],
  );
  return <LoopsContext.Provider value={value}>{children}</LoopsContext.Provider>;
}

export function useLoops(): LoopsContextValue {
  const value = useContext(LoopsContext);
  if (!value) throw new Error("useLoops must be used inside LoopsProvider");
  return value;
}

/** One page of Run history. Small enough to render instantly, large enough
 *  that most Loops never need a second one. */
const RUN_PAGE = 25;

/** How often the health of the background work is re-read. */
const HEALTH_INTERVAL_MS = 60_000;

/**
 * One sentence when the background work behind Loops is not keeping up, and
 * nothing at all when it is.
 *
 * Deliberately not a dashboard. What a person can act on is: Loops may not
 * start on time, or a Run may be waiting far longer than it should. The
 * subsystem names and reason codes stay in diagnostics, where they belong.
 */
export function useLoopHealth(): string | null {
  const [trouble, setTrouble] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const health = await ipc.loopDiagnostics();
        if (!live) return;
        const scheduler = health.subsystems.find((entry) => entry.subsystem === "scheduler");
        if (scheduler && (scheduler.state === "failed" || scheduler.state === "delayed")) {
          setTrouble(
            "Scheduled Loops may not be starting on time on this computer. Everything already recorded is safe.",
          );
          return;
        }
        // A Run waiting behind a Project that is at its limit is waiting
        // correctly, and saying otherwise would turn "busy" into "broken".
        // Only a long wait that nothing explains is worth a person's
        // attention.
        const stuck =
          health.oldestWaitingAgeMs !== null &&
          health.oldestWaitingAgeMs > 60 * 60 * 1000 &&
          health.projectsAtCapacity === 0 &&
          health.executingDepth === 0;
        if (stuck) {
          setTrouble("A Run has been waiting to start for over an hour.");
          return;
        }
        setTrouble(null);
      } catch {
        // Health that cannot be read is unknown, not unhealthy. Saying nothing
        // is more honest than reporting a problem nobody can confirm.
        if (live) setTrouble(null);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), HEALTH_INTERVAL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  return trouble;
}

/**
 * One Loop's Runs. Loaded per Loop rather than with the index, because history
 * is only read on the Runs tab and the index would otherwise pay for it.
 *
 * History is paged, and the page continues from the last Run already held
 * rather than from an offset: Runs are admitted at the top of this list while
 * somebody is reading it, and an offset would skip or repeat rows exactly then.
 */
export function useLoopRuns(loopId: string | null): {
  runs: LoopRun[];
  status: LoopsStatus;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
} {
  const [runs, setRuns] = useState<LoopRun[]>([]);
  const [status, setStatus] = useState<LoopsStatus>("loading");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!loopId) {
      setRuns([]);
      setHasMore(false);
      setStatus("ready");
      return;
    }
    const current = ++generation.current;
    try {
      const next = await ipc.loopRunList(loopId, RUN_PAGE);
      if (current !== generation.current) return;
      setRuns(next);
      setHasMore(next.length === RUN_PAGE);
      setStatus("ready");
    } catch {
      if (current !== generation.current) return;
      setStatus("error");
    }
  }, [loopId]);

  const loadMore = useCallback(async () => {
    const last = runs[runs.length - 1];
    if (!loopId || !last || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      const next = await ipc.loopRunList(loopId, RUN_PAGE, {
        createdAtMs: last.createdAtMs,
        id: last.id,
      });
      // A refresh that started after this request owns the list now.
      if (current !== generation.current) return;
      setRuns((existing) => {
        const seen = new Set(existing.map((run) => run.id));
        return [...existing, ...next.filter((run) => !seen.has(run.id))];
      });
      setHasMore(next.length === RUN_PAGE);
    } catch {
      // The page a person already has stays; the button can be tried again.
    } finally {
      setLoadingMore(false);
    }
  }, [loopId, runs, loadingMore]);

  useEffect(() => {
    void refresh();
    const listener = ipc.on("exec://loop-run-changed", () => void refresh());
    return () => {
      void listener.then((off) => off());
    };
  }, [refresh]);

  return { runs, status, hasMore, loadingMore, loadMore, refresh };
}
