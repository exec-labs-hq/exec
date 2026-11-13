import { useCallback, useEffect, useRef, useState } from 'react';
import { loopRunResume } from '../api/run-page.js';
import { answerProblem, resumeRefusal, type LoopRunPageProps, type LoopRunSnapshot } from '../model/run-page.js';
import { useLoopRun } from './useLoopRun.js';

type Stage = 'idle' | 'submitting' | 'starting' | 'still_starting' | 'paused' | 'complete';
interface Request { id: string; message: string | null }
interface Pending { runId: string; atMs: number }

/** A request survives uncertain delivery; only a new bound session opens a workspace. */
export function useLoopRunResume(
  props: LoopRunPageProps,
  snapshot: LoopRunSnapshot | null,
  refreshSource: () => Promise<LoopRunSnapshot | null>,
) {
  const { loopId, runId, onOpenRun, onOpenWorkspace } = props;
  const [answer, setAnswer] = useState('');
  const [stage, setStage] = useState<Stage>('idle');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const request = useRef<Request | null>(null);
  const submitting = useRef(false);
  const epoch = useRef(0);
  const opened = useRef<string | null>(null);
  const next = useLoopRun(loopId, pending?.runId ?? null);

  useEffect(() => {
    ++epoch.current; request.current = null; submitting.current = false; opened.current = null;
    setAnswer(''); setError(null); setStage('idle'); setPending(null);
    return () => { ++epoch.current; };
  }, [loopId, runId]);

  const resume = useCallback(async (): Promise<void> => {
    if (!snapshot || submitting.current || pending || !snapshot.pause || !snapshot.resume.allowed) return;
    const problem = answerProblem(answer, snapshot.resume.messageRequired);
    if (problem) { setError(problem); return; }
    submitting.current = true; setStage('submitting'); setError(null);
    const current = epoch.current;
    // Retry an uncertain invocation with exactly its first payload and receipt.
    request.current ??= { id: crypto.randomUUID(), message: answer.trim() || null };
    const admittedAt = Date.now();
    try {
      const receipt = await loopRunResume(loopId, snapshot.run.pursuitId, request.current.id, request.current.message);
      if (current !== epoch.current) return;
      if (!receipt.runId || (!receipt.admitted && receipt.reasonCode !== 'already_running')) {
        request.current = null; setStage('idle'); setError(resumeRefusal(receipt.reasonCode));
        void refreshSource(); return;
      }
      // A live Run can belong to another pursuit. Never open it as this resume.
      const source = await refreshSource();
      if (current !== epoch.current) return;
      if (!source) {
        setStage('idle'); setError("Couldn't confirm the resume. Try again with the same answer."); return;
      }
      if (source.run.resumedBy !== receipt.runId) {
        request.current = null; setStage('idle'); setError(resumeRefusal('loop_working')); return;
      }
      setPending({ runId: receipt.runId, atMs: admittedAt }); setStage('starting');
    } catch {
      if (current === epoch.current) {
        setStage('idle'); setError("Couldn't confirm the resume. Try again with the same answer.");
      }
    } finally {
      if (current === epoch.current) submitting.current = false;
    }
  }, [answer, loopId, pending, refreshSource, snapshot]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setStage((current) => current === 'starting' ? 'still_starting' : current), Math.max(0, 60_000 - (Date.now() - pending.atMs)));
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    const page = next.snapshot;
    if (!pending || !page || snapshot?.run.resumedBy !== pending.runId) return;
    if (page.pause || page.run.phase === 'needs_human') {
      setStage('paused');
      if (opened.current !== page.run.id) {opened.current = page.run.id; onOpenRun(loopId, page.run.id);}
      return;
    }
    if (page.run.phase === 'settled') { setStage('complete'); return; }
    const workspace = page.workspace;
    if (stage === 'starting' && Date.now() - pending.atMs < 60_000 && page.run.phase === 'running' && workspace && !workspace.archived && workspace.conversationId
      && workspace.conversationId !== snapshot.workspace?.conversationId && opened.current !== page.run.id) {
      opened.current = page.run.id;
      onOpenWorkspace(workspace.threadId, workspace.conversationId);
    }
  }, [loopId, next.snapshot, onOpenRun, onOpenWorkspace, pending, snapshot, stage]);

  const busy = stage === 'submitting' || stage === 'starting' || stage === 'still_starting';
  const problem = answerProblem(answer, snapshot?.resume.messageRequired ?? false);
  const refusal = snapshot && !snapshot.resume.allowed ? resumeRefusal(snapshot.resume.refusal) : null;
  const boundWorkspace = next.snapshot?.workspace;
  const canOpenWorkspace = Boolean(pending && snapshot?.run.resumedBy === pending.runId && boundWorkspace?.conversationId
    && !boundWorkspace.archived && boundWorkspace.conversationId !== snapshot?.workspace?.conversationId
    && !next.snapshot?.pause && next.snapshot?.run.phase === 'running');
  return {
    answer, setAnswer, stage, error, busy, problem, refusal, resume,
    answerLocked: busy || Boolean(request.current && error),
    nextSnapshot: next.snapshot,
    progressError: pending ? next.error : null,
    retryProgress: next.refresh,
    canOpenWorkspace,
    onOpenBoundWorkspace: () => {
      if (canOpenWorkspace && boundWorkspace?.conversationId) onOpenWorkspace(boundWorkspace.threadId, boundWorkspace.conversationId);
    },
    onOpenResumedRun: () => { if (pending) onOpenRun(loopId, pending.runId); },
  };
}

export type LoopRunResumeState = ReturnType<typeof useLoopRunResume>;
