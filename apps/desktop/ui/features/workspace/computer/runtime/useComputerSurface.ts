import { useCallback, useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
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
  display: ComputerDisplayMetrics;
  takenOver: boolean;
  controlError: string | null;
  takeOver: () => void;
  returnToSandbox: () => void;
  targetApp?: string;
  streamUrl: string | null;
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
  const takenOverRef = useRef(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<ComputerCursorState>({
    x: 0,
    y: 0,
    active: false,
    agentName: initialAgentName || 'Agent',
  });
  const [currentFrameUrl, setCurrentFrameUrl] = useState<string | null>(null);
  const loadingFrameRef = useRef(false);

  // Exec supplies the live endpoint with every open request; never guess one.
  const streamUrl = initialStreamUrl || null;

  const refreshFrame = useCallback(() => {
    if (!streamUrl || loadingFrameRef.current) return;
    const nextUrl = `${streamUrl}?t=${Date.now()}`;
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
      setControlError(null);
      takenOverRef.current = payload.takenOver;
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
      if (!mounted || takenOverRef.current) return;

      // Refresh frame immediately on agent action
      refreshFrame();

      setCursor((current) => {
        // The driver reports display points; clamp them onto the display.
        const x = typeof action.x === 'number'
          ? Math.min(displayMetrics.displayWidth, Math.max(0, action.x))
          : current.x;
        const y = typeof action.y === 'number'
          ? Math.min(displayMetrics.displayHeight, Math.max(0, action.y))
          : current.y;

        const resolvedAgent = action.agentName || current.agentName;

        return {
          x,
          y,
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
    takenOverRef.current = true;
    setTakenOver(true);
    setCursor((c) => ({ ...c, active: false }));
    setControlError(null);
    void computerTakeOver().catch(() => {
      takenOverRef.current = false;
      setTakenOver(false);
      const message = "Couldn't move the app to your screen. Try taking control again.";
      setControlError(message);
      showErrorToast(message, 'computer:take-over');
    });
  }, []);

  const returnToSandbox = useCallback(() => {
    // Native confirmation is the authority; a failed move keeps human control.
    setControlError(null);
    void computerReturnToSandbox().catch(() => {
      const message = "Couldn't return the app to the agent display. Try again.";
      setControlError(message);
      showErrorToast(message, 'computer:return');
    });
  }, []);

  return {
    containerRef,
    containerSize,
    cursor,
    display: displayMetrics,
    takenOver,
    controlError,
    takeOver,
    returnToSandbox,
    targetApp,
    streamUrl,
    currentFrameUrl,
  };
}
