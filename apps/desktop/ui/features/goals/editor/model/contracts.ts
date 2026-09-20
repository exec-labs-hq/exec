import type { RemotePlan } from '../../model/contracts.js';
import type { PlanImplementationRequest } from '../../model/implementation.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';

export interface PlanEditorPageProps {
  planId: string;
  onNavigate: (target: string) => void;
  onBindPlanRepository: (plan: RemotePlan) => Promise<void>;
  onStartPlanImplementation: (request: PlanImplementationRequest) => Promise<void>;
  onRequestPlanReview: () => void;
  onRequestPlanCommentReview: (context: string) => void;
  terminalAgents?: readonly TerminalPromptAgent[];
  onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  inspectorHost?: HTMLElement | null;
}
