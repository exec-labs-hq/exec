import type {
  PromptDestinationOptions,
  PromptTerminalTabOption,
} from '../../../../../conversations/public.js';
import type {
  DocumentAgentPhase,
  DocumentAgentRecovery,
} from '../../../agent/model/contracts.js';

export type DocumentComposerPickerKind = 'harness' | 'model' | 'destination';

export interface MarkdownDocumentComposerProps {
  threadId: string;
  documentTitle: string;
  destination?: PromptDestinationOptions;
  phase: DocumentAgentPhase | null;
  activity: string | null;
  startedAt: number | null;
  busyElsewhere: boolean;
  recovery: DocumentAgentRecovery | null;
  notice: string | null;
  canRevert: boolean;
  onSubmit: (input: {
    instruction: string;
    harnessId: string;
    modelId: string;
    agentLabel: string;
  }) => void;
  onStop: () => void;
  onOpenBusyDocument: () => void;
  onRevert: () => void;
  onDismissNotice: () => void;
  onOpenAgentSettings: () => void;
  onSubmitToTerminalTab?: (terminal: PromptTerminalTabOption, text: string) => Promise<void>;
}
