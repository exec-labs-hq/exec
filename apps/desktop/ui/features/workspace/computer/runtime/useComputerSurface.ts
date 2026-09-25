import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computerReturnToSandbox,
  computerTakeOver,
  onComputerAction,
  onComputerTakenOver,
  type ComputerActionPayload,
} from '../../../../platform/tauri/computer.js';
import {
  DEFAULT_DISPLAY_METRICS,
  type ComputerCursorState,
  type ComputerDisplayMetrics,
} from '../model/types.js';

interface UseComputerSurfaceOptions {
  initialStreamUrl?: string;
  targetApp?: string;
  initialAgentName?: string;
}

export interface ComputerSurface {
  containerRef: React.RefObject<HTMLDivElement | null>;
  containerSize: { width: number; height: number };
  cursor: ComputerCursorState;
  takenOver: boolean;
  takeOver: () => void;
  returnToSandbox: () => void;
  targetApp?: string;
  streamUrl: string;
  currentFrameUrl: string | null;
}

export function useComputerSurface({
  initialStreamUrl,
  targetApp,
  initialAgentName,
}: UseComputerSurfaceOptions = {}): ComputerSurface {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [displayMetrics] = useState<ComputerDisplayMetrics>(DEFAULT_DISPLAY_METRICS);
  const [takenOver, setTakenOver] = useState(false);
  const [cursor, setCursor] = useState<ComputerCursorState>({
    x: 50,
    y: 50,
    active: false,
    agentName: initialAgentName || 'Agent',
  });
  const [currentFrameUrl, setCurrentFrameUrl] = useState<string | null>(null);
  const loadingFrameRef = useRef(false);

  const streamUrl = initialStreamUrl || 'http://127.0.0.1:62995/computer/stream';

  const refreshFrame = useCallback(() => {
    if (loadingFrameRef.current) return;
    const base = streamUrl.replace(/\/stream$/, '/frame');
    const nextUrl = `${base}?t=${Date.now()}`;
    loadingFrameRef.current = true;
    const img = new Image();
    img.onload = () => {
      loadingFrameRef.current = false;
      setCurrentFrameUrl(nextUrl);
    };
    img.onerror = () => {
      loadingFrameRef.current = false;
    };
    img.src = nextUrl;
  }, [streamUrl]);

  // Initial frame load and periodic fallback refresh
  useEffect(() => {
    refreshFrame();
    const interval = setInterval(refreshFrame, 1000);
    return () => clearInterval(interval);
  }, [refreshFrame]);

  // Track container pixel dimensions
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setContainerSize({
          width: Math.round(entry.contentRect.width),
          height: Math.round(entry.contentRect.height),
        });
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Synchronize takeover state with native backend
  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;

    void onComputerTakenOver((payload) => {
      if (!mounted) return;
      setTakenOver(payload.takenOver);
      if (payload.takenOver) {
        setCursor((c) => ({ ...c, active: false }));
      }
    }).then((stop) => {
      if (mounted) unlisten = stop;
      else stop();
    });

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  // Subscribe to real-time action telemetry from Tauri
  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;

    void onComputerAction((action: ComputerActionPayload) => {
      if (!mounted) return;

      // Reset takeover if a new action arrives from an agent
      setTakenOver(false);

      // Refresh frame immediately on agent action
      refreshFrame();

      setCursor((current) => {
        let xPct = current.x;
        let yPct = current.y;

        if (typeof action.x === 'number') {
          xPct = action.x > 100
            ? Math.min(100, Math.max(0, (action.x / displayMetrics.displayWidth) * 100))
            : action.x;
        }

        if (typeof action.y === 'number') {
          yPct = action.y > 100
            ? Math.min(100, Math.max(0, (action.y / displayMetrics.displayHeight) * 100))
            : action.y;
        }

        const resolvedAgent = action.agentName || current.agentName;

        return {
          x: xPct,
          y: yPct,
          active: true,
          action: action.type,
          text: action.text,
          key: action.key,
          agentName: resolvedAgent,
          lastActionTimestamp: Date.now(),
        };
      });
    }).then((stop) => {
      if (mounted) unlisten = stop;
      else stop();
    });

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, [displayMetrics, refreshFrame]);

  const takeOver = useCallback(() => {
    setTakenOver(true);
    setCursor((c) => ({ ...c, active: false }));
    void computerTakeOver().catch(() => {});
  }, []);

  const returnToSandbox = useCallback(() => {
    setTakenOver(false);
    void computerReturnToSandbox().catch(() => {});
  }, []);

  return {
    containerRef,
    containerSize,
    cursor,
    takenOver,
    takeOver,
    returnToSandbox,
    targetApp,
    streamUrl,
    currentFrameUrl,
  };
}
