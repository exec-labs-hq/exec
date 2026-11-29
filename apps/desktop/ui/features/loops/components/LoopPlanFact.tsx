import { useEffect, useState } from 'react';
import { extractHostIdFromId, LOCAL_HOST_ID } from '../../../entities/ssh-host/public.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { on } from '../../../platform/tauri/events.js';
import { planBoardList, type PlanBoardItem, type PlanFileTarget } from '../../plans/public.js';
import type { LoopView } from '../model/contracts.js';

// Plan folders are project-relative. Older native builds returned a host-qualified reference.
function projectPlanReference(reference: string | null | undefined, projectHostId: string): string | null {
  if (!reference) return null;
  const referenceHostId = extractHostIdFromId(reference);
  if (referenceHostId === LOCAL_HOST_ID) return reference;
  if (referenceHostId !== projectHostId || !reference.startsWith(referenceHostId)) return null;
  return reference.slice(referenceHostId.length).replace(/^(?:__|~|::)/, '');
}

/** Read the same owned file-backed board the Plans page uses. */
export function LoopPlanFact({loop, threads, onOpenPlan}: {
  loop: LoopView; threads?: Thread[]; onOpenPlan?: (target: PlanFileTarget) => Promise<void>;
}) {
  const [plan, setPlan] = useState<PlanBoardItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const related = JSON.stringify(threads?.filter((thread) => thread.loopId === loop.id).map((thread) => thread.id) ?? []);
  const policy = loop.settings?.planPolicy ?? 'agent';
  const projectHostId = extractHostIdFromId(loop.projectId);
  const planFolder = projectPlanReference(loop.planRef, projectHostId);
  useEffect(() => {
    let active = true; let reading = false; let again = false;
    setPlan(null); setError(null);
    if (policy === 'none' && !loop.planRef) return;
    const ids = new Set<string>(JSON.parse(related) as string[]);
    const read = async () => {
      if (!active) return;
      if (reading) {again = true; return;}
      reading = true;
      try {
        const board = await planBoardList(loop.projectId);
        if (active) {setPlan(board.items.find((item) => item.invalidReason === null && (loop.planRef
          ? item.folder === planFolder : (item.threadId !== null && ids.has(item.threadId)) || (item.workspaceThreadId !== null && ids.has(item.workspaceThreadId)))) ?? null); setError(null);}
      } catch {if (active) setError("Couldn't read the plan. Try again.");}
      finally {reading = false; if (active && again) {again = false; void read();}}
    };
    void read();
    const off = on('exec://loops-changed', () => void read());
    const timer = window.setInterval(() => void read(), 5000);
    return () => {active = false; window.clearInterval(timer); void off.then((unlisten) => unlisten()).catch(() => undefined);};
  }, [loop.planRef, loop.projectId, planFolder, policy, related]);
  const threadId = plan?.workspaceThreadId ?? threads?.find((thread) => thread.loopId === loop.id && thread.state === 'active')?.id ?? null;
  if (policy === 'none' && !loop.planRef) return <span>No plan</span>;
  const label = plan
    ? `${projectPlanReference(plan.id, projectHostId) ?? plan.id} - ${plan.checklistDone} of ${plan.checklistTotal} done`
    : planFolder ?? loop.planRef ?? 'Written on the first Run';
  return <span>
    {plan && threadId && onOpenPlan ? <button type="button" className="rounded-sm text-primary underline-offset-2 interactive-surface hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => {
      void onOpenPlan({threadId, folder: plan.folder, file: 'plan.md'}).catch(() => setError("Couldn't open this plan. Its work tree may be archived."));
    }}>{label}</button> : label}
    {error && <span role="status" className="ml-2 text-[11px] text-muted-foreground">{error}</span>}
  </span>;
}
