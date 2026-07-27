import type { CadenceTask } from "./cadence-model.js";

export function CadencePhaseStrip({
  task,
  onOpenPlan,
}: {
  task: CadenceTask;
  onOpenPlan: () => void;
}): React.JSX.Element {
  return (
    <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border bg-sidebar/35 px-3 text-[10.5px] text-muted-foreground">
      <span className="font-medium uppercase tracking-[0.08em]">
        Phase 2 of 4
      </span>
      <span className="text-success">✓ Store</span>
      <span className="text-foreground">● Coordinator</span>
      <span>○ UI states</span>
      <span>○ Integration</span>
      <button
        type="button"
        onClick={onOpenPlan}
        className="ml-auto rounded-sm px-2 py-1 hover:bg-muted hover:text-foreground"
      >
        plan.md
      </button>
    </div>
  );
}
