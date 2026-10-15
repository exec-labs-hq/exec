import { useRef, useState } from "react";
import { studioGenerateImage } from "../../../platform/tauri/studio/generation.js";
import { classifyRetryError, type RetryOutcome } from "./generation-retry-copy.js";

export interface GenerationRetryPorts {
  projectId: string;
  clientId: string;
  /** Read at call time: false when the canvas session was replaced or closed. */
  isCurrent: () => boolean;
}
export interface GenerationRetry {
  /** One explicit call per click; never automatic. Dedupe across clicks and clients is the host claim. */
  retry: (failedGenerationId: string) => Promise<RetryOutcome>;
  pending: string | null;
  notice: { generationId: string; message: string } | null;
}

/** Placeholder Try again (design 8.4). Distinct from the composer strip's Try again, which never purchases. */
export function useGenerationRetry(ports: GenerationRetryPorts): GenerationRetry {
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<GenerationRetry["notice"]>(null);
  const busy = useRef(false);
  const latest = useRef(ports);
  latest.current = ports;
  const retry = async (generationId: string): Promise<RetryOutcome> => {
    if (busy.current) return "refused";
    const call = latest.current;
    if (!call.isCurrent()) return "stale";
    busy.current = true;
    setPending(generationId);
    setNotice(null);
    try {
      await studioGenerateImage({ project_id: call.projectId, client_id: call.clientId, retry_of: generationId });
      return "started";
    } catch (error) {
      if (!latest.current.isCurrent()) return "stale";
      const failure = classifyRetryError(error);
      setNotice({ generationId, message: failure.message });
      return failure.outcome;
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  return { retry, pending, notice };
}
