/**
 * Side-by-side review of an agent-authored draft.
 *
 * Nothing an agent writes reaches plan.md through this surface without a person
 * pressing Apply, so the two columns are deliberately literal: the exact text
 * that is there now, and the exact text that would replace it.
 */
import { Button } from "@astryxdesign/core/Button";

export function PlanProposal({
  current,
  proposed,
  isBusy,
  onApply,
  onDiscard,
}: {
  current: string;
  proposed: string;
  isBusy: boolean;
  onApply: () => void;
  onDiscard: () => void;
}): React.JSX.Element {
  return (
    <div className="mx-auto max-w-[980px] overflow-hidden rounded-card border border-border bg-card">
      <div className="flex h-11 items-center border-b border-border px-3">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-foreground">Proposed plan changes</p>
          <p className="text-[10.5px] text-muted-foreground">Review the complete draft before applying.</p>
        </div>
        <Button label="Discard" variant="ghost" size="sm" onClick={onDiscard} />
        <Button
          label={isBusy ? "Applying…" : "Apply proposal"}
          variant="primary"
          size="sm"
          isDisabled={isBusy}
          onClick={onApply}
        />
      </div>
      <div className="grid min-h-[520px] grid-cols-2 divide-x divide-border">
        <section className="min-w-0">
          <p className="border-b border-border px-4 py-2 text-[10.5px] font-medium text-muted-foreground">
            Current draft
          </p>
          <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap px-4 py-3 font-mono text-[11px] leading-5 text-foreground">
            {current}
          </pre>
        </section>
        <section className="min-w-0 bg-sidebar/30">
          <p className="border-b border-border px-4 py-2 text-[10.5px] font-medium text-muted-foreground">
            AI proposal
          </p>
          <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap px-4 py-3 font-mono text-[11px] leading-5 text-foreground">
            {proposed}
          </pre>
        </section>
      </div>
    </div>
  );
}
