import { useCallback, useEffect, useRef, useState } from 'react';
import { loopRunStart } from '../api/run-page.js';
import { useLoopRun } from './useLoopRun.js';

export function useLoopRunStart(loopId: string, onOpenWorkspace?: (threadId: string, conversationId: string) => void, onOpenRun?: (loopId: string, runId: string) => void, existingRunId: string | null = null) {
  const generation = useRef(0);
  const request = useRef<string | null>(null);
  const submitting = useRef(false);
  const opened = useRef<string | null>(null);
  const [pending, setPending] = useState<{runId: string; atMs: number} | null>(null);
  const [busy, setBusy] = useState(false);
  const [late, setLate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = useLoopRun(loopId, pending?.runId ?? existingRunId);
  useEffect(() => {
    ++generation.current; submitting.current = false; request.current = null; opened.current = null;
    setPending(null); setBusy(false); setLate(false); setError(null);
    return () => {++generation.current;};
  }, [loopId]);
  const start = useCallback(async () => {
    if (submitting.current) return;
    const epoch = generation.current;
    submitting.current = true; setBusy(true); setError(null); setLate(false);
    request.current ??= crypto.randomUUID();
    const atMs = Date.now();
    try {
      const result = await loopRunStart(loopId, request.current);
      if (epoch !== generation.current) return;
      request.current = null;
      if (!result.runId || (!result.admitted && result.reasonCode !== 'already_running')) {
        setError(result.reasonCode === 'too_close_to_next_time' ? 'The next Run is due in less than 10 minutes.' : 'This Loop could not start. Check its Project and agent.');
        setBusy(false); return;
      }
      setPending({runId: result.runId, atMs});
    } catch {
      if (epoch !== generation.current) return;
      setError("Couldn't confirm the start. Try again to check the same request."); setBusy(false);
    } finally {if (epoch === generation.current) submitting.current = false;}
  }, [loopId]);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {setLate(true); setBusy(false);}, Math.max(0, 60_000 - (Date.now() - pending.atMs)));
    return () => window.clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    const snapshot = page.snapshot;
    const workspace = snapshot?.workspace;
    if (!pending || !snapshot) return;
    if (snapshot.pause || snapshot.run.phase === 'needs_human') {
      setBusy(false);
      if (opened.current !== pending.runId) {opened.current = pending.runId; onOpenRun?.(loopId, pending.runId);}
      return;
    }
    if (snapshot.run.phase === 'settled') {setBusy(false); return;}
    if (workspace?.conversationId && !workspace.archived && snapshot.run.phase === 'running' && !late && Date.now() - pending.atMs < 60_000 && opened.current !== pending.runId) {
      opened.current = pending.runId; setBusy(false); onOpenWorkspace?.(workspace.threadId, workspace.conversationId);
    }
  }, [late, loopId, onOpenRun, onOpenWorkspace, page.snapshot, pending]);
  const workspace = page.snapshot?.workspace;
  return {start, busy, runId: pending?.runId ?? existingRunId, error: error ?? page.error,
    status: busy ? 'Preparing workspace from the default branch' : late ? 'Still preparing. You can leave this page. Exec keeps going.' : null,
    canOpenWorkspace: Boolean(workspace?.conversationId && !workspace.archived && !page.snapshot?.pause && page.snapshot?.run.phase === 'running'),
    openWorkspace: () => {if (workspace?.conversationId && !workspace.archived && !page.snapshot?.pause && page.snapshot?.run.phase === 'running') onOpenWorkspace?.(workspace.threadId, workspace.conversationId);},
  };
}
