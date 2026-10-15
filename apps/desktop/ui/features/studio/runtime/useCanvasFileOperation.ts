import { useEffect, useRef, useState } from "react";
import { on } from "../../../platform/tauri/events.js";
import { fileOperationResult, cancelFileOperation } from "../api/files.js";
import type {
  StudioFileOperationStart,
  StudioFileOperationStatus,
} from "../model/file-operation.js";
export function useCanvasFileOperation(projectId: string) {
  const [status, setStatus] = useState<StudioFileOperationStatus | null>(null);
  const owner = useRef<{
    live: boolean;
    busy: boolean;
    token: string | null;
    attempt: object | null;
    status: StudioFileOperationStatus | null;
    ready: Promise<void>;
  }>({
    live: false,
    busy: false,
    token: null,
    attempt: null,
    status: null,
    ready: Promise.resolve(),
  });
  useEffect(() => {
    const current = {
      live: true,
      busy: false,
      token: null as string | null,
      attempt: null as object | null,
      status: null as StudioFileOperationStatus | null,
      ready: Promise.resolve(),
    };
    owner.current = current;
    let unlisten: (() => void) | undefined;
    const accept = (next: StudioFileOperationStatus) => {
      if (!current.live) return;
      if (
        current.status &&
        current.status.state !== "pending" &&
        next.state === "pending"
      )
        return;
      current.status = next;
      current.busy = next.state === "pending";
      setStatus(next);
    };
    current.ready = on("studio://file-operation", (event) => {
      if (
        event.projectId === projectId &&
        event.operationToken === current.token
      )
        accept(event.status);
    }).then((stop) => {
      if (current.live) unlisten = stop;
      else stop();
    });
    // Own setup failures immediately; start still awaits the original rejection.
    void current.ready.catch(() => undefined);
    setStatus(null);
    return () => {
      current.live = false;
      unlisten?.();
      if (current.token && current.busy)
        void cancelFileOperation(current.token).catch(() => undefined);
    };
  }, [projectId]);
  const start = async (effect: () => Promise<StudioFileOperationStart>) => {
    const current = owner.current;
    if (!current.live) throw new Error("This canvas is no longer open.");
    if (current.busy)
      throw new Error("Finish the current file action and try again.");
    const attempt = {};
    current.attempt = attempt;
    current.busy = true;
    current.token = null;
    current.status = { state: "pending" };
    setStatus(current.status);
    try {
      await current.ready;
      if (!current.live || current.attempt !== attempt) return;
      const result = await effect();
      if (!current.live || current.attempt !== attempt) {
        if (result.state === "pending")
          void cancelFileOperation(result.operationToken).catch(
            () => undefined,
          );
        return;
      }
      if (result.state === "completed") {
        current.status = result;
        current.busy = false;
        setStatus(result);
        return;
      }
      current.token = result.operationToken;
      const next = await fileOperationResult(result.operationToken);
      if (!current.live || current.attempt !== attempt || current.token !== result.operationToken) return;
      if (
        current.status &&
        current.status.state !== "pending" &&
        next.state === "pending"
      )
        return;
      current.status = next;
      current.busy = next.state === "pending";
      setStatus(next);
    } catch (reason) {
      if (!current.live || current.attempt !== attempt || current.status?.state !== "pending") return;
      if (current.live) {
        current.busy = false;
        current.status = {
          state: "failed",
          error: {
            code: "file_operation_failed",
            message: "This file action could not finish. Try again.",
            retryable: true,
          },
        };
        setStatus(current.status);
      }
      throw reason;
    }
  };
  return { status, start };
}
