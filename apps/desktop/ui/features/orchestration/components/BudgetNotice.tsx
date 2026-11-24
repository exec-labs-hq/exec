import { Button } from '@astryxdesign/core/Button';

import { showErrorToast } from '../../../components/toast.js';
import { orchestrationRaiseRunBudget } from '../api/messages.js';

/** The run reached its limit on agents; a person decides whether it may go on. */
export function BudgetNotice({ runId, onRaised }: { runId: string; onRaised: () => void }): React.JSX.Element {
  return (
    <div role="status" className="flex items-center gap-2 border-t border-border px-3 py-2">
      <p className="min-w-0 flex-1 type-caption text-foreground">This run reached its limit on agents.</p>
      <Button
        label="Allow 100 more"
        size="sm"
        variant="secondary"
        clickAction={async () => {
          try {
            await orchestrationRaiseRunBudget(runId, 100);
            onRaised();
          } catch {
            showErrorToast("Couldn't raise the agent limit. Try again.", 'orch:budget');
          }
        }}
      />
    </div>
  );
}
