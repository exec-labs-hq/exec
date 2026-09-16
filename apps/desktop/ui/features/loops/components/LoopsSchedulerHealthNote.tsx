import { useLoopHealth } from '../hooks/useLoopHealth.js';

/** Healthy scheduler state is silent; only a recoverable delay needs a visible line. */
export function LoopsSchedulerHealthNote(): React.JSX.Element | null {
  const trouble = useLoopHealth();
  return trouble ? <p className="mb-3 text-[11.5px] text-muted-foreground" role="status">{trouble}</p> : null;
}
