import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { CanvasAgent } from '../../../../features/studio/public.js';

export type CanvasCloseDecision = 'proceed' | 'cancelled' | 'stuck';

/**
 * Closing the Canvas an agent is working on first asks, then stops the run and waits for its
 * confirmed closure. The tab may close only on 'proceed'; 'stuck' means the stop was not confirmed.
 */
export async function settleCanvasForClose({ agent, tab, confirm, action = 'close' }: {
  agent: CanvasAgent;
  tab: CanvasWorkspaceTab;
  confirm: (message: string) => boolean;
  /** What the person is about to do, for the question; closing by default. */
  action?: string;
}): Promise<CanvasCloseDecision> {
  if (agent.state.run?.tabId !== tab.id) return 'proceed';
  if (!confirm(`An agent is still working on ${tab.title}. Stop it and ${action}?`)) return 'cancelled';
  try {
    return (await agent.settleForTab(tab.id)) ? 'proceed' : 'stuck';
  } catch {
    return 'stuck';
  }
}
