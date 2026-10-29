import { harnessIconKey, HarnessIcon } from '../../agents/public.js';
import type { WorkerView } from '../model/contracts.js';

const MAX_LOGOS = 3;

/**
 * The logos of the kinds of agent involved, one per kind, side by side so each
 * stays legible. Decorative: the button's accessible name and state say the rest.
 */
export function AgentLogos({ workers }: { workers: readonly WorkerView[] }): React.JSX.Element {
  const kinds = [...new Set(workers.map((worker) => harnessIconKey(worker.harnessId)))];
  const overflow = Math.max(0, kinds.length - MAX_LOGOS);
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center gap-1">
      {kinds.slice(0, MAX_LOGOS).map((kind) => (
        <HarnessIcon key={kind} harnessId={kind} label="" size="sm" />
      ))}
      {overflow > 0 && <span className="text-muted-foreground tabular-nums" title={`${overflow} more agent ${overflow === 1 ? 'type' : 'types'}`}>+{overflow}</span>}
    </span>
  );
}
