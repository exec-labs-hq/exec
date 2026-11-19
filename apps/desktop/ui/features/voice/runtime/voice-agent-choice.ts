import type { AgentChoice } from '../model/destination.js';
import { runVoiceTool, type VoiceToolContext, type VoiceToolOutput } from '../model/voice-tools.js';

export const AGENT_CHANGE_FAILED = "Couldn't change the agent right now. Try again.";
export const AGENT_CHANGE_STALE = 'The call changed while the agent was being chosen. Ask again to choose an agent.';

/** Distinct agent changes one mounted call may make; an admitted call id keeps its outcome, none is evicted. */
export const AGENT_CALL_LIMIT = 128;
export const AGENT_CALL_LIMIT_REACHED = 'This call has made too many agent changes. Start a new call to continue.';

export interface AgentChoiceRun {
  args: Record<string, unknown>;
  /** The context the choice is validated against, already holding any catalogs read for it. */
  context: VoiceToolContext;
  /** The real selection. A rejection or a thrown error means the agent did not change. */
  apply: (agent: AgentChoice) => void | Promise<void>;
  /** The real effort store write. */
  setEffort?: VoiceToolContext['setEffort'];
  /** False once the account, call or destination this choice began under has moved on. */
  current: () => boolean;
  /** Record the committed pick on the live context. */
  commit: (agent: AgentChoice) => void;
}

/**
 * choose_agent with a native selection that can fail: validate against a copy, await the real
 * selection, and only then write the effort and answer success, so a failed or obsolete change is
 * never announced and never half applied.
 */
export async function runAgentChoice(run: AgentChoiceRun): Promise<VoiceToolOutput> {
  if (!run.current()) return { ok: false, error: AGENT_CHANGE_STALE };
  let picked: AgentChoice | null = null;
  let effort: [string, string] | null = null;
  const staged: VoiceToolContext = {
    ...run.context,
    chooseAgent: (agent) => { picked = agent; },
    setEffort: (modelId, level) => { effort = [modelId, level]; },
  };
  const output = runVoiceTool('choose_agent', run.args, staged);
  if (output.ok !== true) return output;
  if (picked) {
    try {
      const change = run.apply(picked);
      if (change) await change;
    } catch {
      return { ok: false, error: AGENT_CHANGE_FAILED };
    }
    if (!run.current()) return { ok: false, error: AGENT_CHANGE_STALE };
    run.commit(picked);
  }
  if (effort) run.setEffort?.(effort[0], effort[1]);
  return output;
}
