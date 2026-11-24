export { ThreadActivityTrace } from './components/ThreadActivityTrace.js';
export { UserMessageCopy } from './components/UserMessageCopy.js';
export { AssistantMessageFooter } from './components/AssistantMessageFooter.js';
export { ThreadAssistantMessage } from './components/ThreadAssistantMessage.js';
export { ThreadApprovalRequest } from './components/ThreadApprovalRequest.js';
export { ToolCallRow } from './components/ToolCallRow.js';
export { ThreadCodeArtifact } from './components/ThreadCodeArtifact.js';
export { AttachmentCard } from './components/AttachmentCard.js';
export { ThreadDecisionReceipt } from './components/ThreadDecisionReceipt.js';
export { parseMessageAttachments } from '../composer/attachments/model/attachment-format.js';
export { ThreadLoadingIndicator } from './components/ThreadLoadingIndicator.js';
export { ThreadQuestionRequest } from './components/ThreadQuestionRequest.js';
export { ConversationWelcome } from './components/ConversationWelcome.js';
export { WelcomeSuggestions } from './components/WelcomeSuggestions.js';
export { HarnessThreadView } from './components/HarnessThreadView.js';
export { TaskCompletionSummary } from './components/TaskCompletionSummary.js';
export { ThreadErrorCard } from './components/ThreadErrorCard.js';
export { harnessErrorMessage } from './model/harness-transcript/public.js';
export type {
  ThreadActivityEntry,
  ThreadActivityStatus,
  ThreadActivityTraceProps,
  ThreadApprovalChoice,
  ThreadApprovalRequestProps,
  ThreadAssistantMessageProps,
  WorkspaceFileLinkPort,
  ThreadCodeArtifactProps,
  ThreadQuestionRequestProps,
} from './model/thread-primitives.js';
export type { HarnessThreadViewProps } from './model/harness-thread-view.js';
export { assistantMessageKey, liveTailMessageKey, turnIdOfMessageKey } from './model/stream.js';
export { clearLiveTailBuffers } from './model/live-tail-buffer.js';
export { useLiveTailCapture } from './runtime/useLiveTailCapture.js';
export { pendingHarnessDecisions } from './model/harness-decisions.js';
export type { PendingHarnessDecision, SettledHarnessDecision } from './model/harness-decisions.js';
export { UNCONTROLLED_COPY } from './model/agent-turn.js';
export type {
  AgentTurnHandle,
  TurnProgress,
  TurnScope,
  TurnTermination,
} from './model/agent-turn.js';
export { startAgentTurn, runAgentTurn } from './runtime/agent-turn.js';
export { decodeBase64Text, formatByteCount } from './model/tool-presentation.js';

export { useOutputCopy } from './runtime/useOutputCopy.js';
export { useCopyFeedback } from './runtime/useCopyFeedback.js';
export { useHarnessThreadView } from './hooks/useHarnessThreadView.js';
export { TranscriptViewport } from './components/TranscriptViewport.js';
export { surfaceBottomInset } from './model/composer-clearance.js';
