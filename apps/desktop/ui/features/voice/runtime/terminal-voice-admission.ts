import type { TerminalPromptAgent } from '../../terminal/public.js';
import { withTerminalBrief } from '../model/brief.js';
import { noWorktreeSentence, type AgentChoice, type VoiceDestination } from '../model/destination.js';
import { VoiceRefusal, type VoiceAdmission } from './voice-admission-contract.js';

export interface TerminalVoicePorts {
  choice: AgentChoice | null;
  /** Read at admission and again before launch, so a removed or disabled agent is never substituted. */
  agents: () => readonly TerminalPromptAgent[];
  threadId: (repositoryId: string) => string | null;
  /** Resolves only after native launch acceptance or confirmed typed prompt submission. */
  deliver: (agent: TerminalPromptAgent, text: string, threadId: string) => Promise<void>;
}

export function admitTerminalVoiceRequest(ports: TerminalVoicePorts, destination: VoiceDestination, text: string, note?: string): VoiceAdmission {
  if (destination.kind !== 'project') throw new VoiceRefusal('Choose a project on the call before using a terminal agent.');
  const selected = ports.agents().find(agent => agent.id === ports.choice?.harnessId);
  if (!selected) throw new VoiceRefusal("The selected terminal agent isn't ready. Choose another agent on the call.");
  const threadId = ports.threadId(destination.repositoryId);
  if (!threadId) throw new VoiceRefusal(noWorktreeSentence(destination.repositoryName));
  return {
    kind: 'terminal', sessionId: null,
    message: `Opened ${selected.name} with your request. Follow its terminal for progress.`,
    submit: async () => {
      const agent = ports.agents().find(candidate => candidate.id === selected.id);
      if (!agent) throw new VoiceRefusal(`${selected.name} isn't ready. Choose another agent on the call.`);
      await ports.deliver(agent, withTerminalBrief(text, note), threadId);
    },
  };
}
