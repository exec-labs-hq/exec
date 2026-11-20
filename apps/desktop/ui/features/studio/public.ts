export { parsePopoutPayload } from './runtime/popout-payload.js';
export { StudioWorkspaceProvider } from './components/StudioWorkspaceProvider.js';
export { useStudioWorkspace } from './runtime/workspace-context.js';
export { usePendingCanvasTitles } from './runtime/usePendingCanvasTitles.js';
export { useSavedCanvasRefresh } from './runtime/useSavedCanvasRefresh.js';
export type { StudioWorkspaceOwner } from './runtime/workspace-context.js';
export { useCanvasPopoutHost } from './runtime/useCanvasPopoutHost.js';
export { useCanvasTabCommands } from './runtime/useCanvasTabCommands.js';
export { useStudioProject } from './runtime/useStudioProject.js';
export type {
  CanvasViewProps, CanvasTabChange, CanvasTabCommands,
  StudioWorkspaceProviderProps,
} from './model/contracts.js';
export type { StudioProjectView } from './model/project-view.js';
export { useCanvasAgent } from './agent/runtime/useCanvasAgent.js';
export { useCanvasTabSettle } from './agent/runtime/useCanvasTabSettle.js';
export type { CanvasAgentIO } from './agent/runtime/useCanvasAgent.js';
export type {
  CanvasAgent, CanvasAgentPhase, CanvasAgentResult, CanvasAgentRun, CanvasAgentStart, CanvasSelectionChip,
} from './agent/model/contracts.js';
export { useCanvasComposerContext } from './composer/runtime/useCanvasComposerContext.js';
export type { CanvasComposerContext } from './composer/runtime/useCanvasComposerContext.js';
export type { CanvasComposerSnapshot } from './composer/model/composer-chip.js';
export { useImageModelChoice } from './composer/runtime/useImageModelChoice.js';
export type { ImageModelState } from './composer/runtime/useImageModelChoice.js';
export { useMediaModelChoice } from './composer/runtime/useMediaModelChoice.js';
export type { MediaComposerState } from './composer/runtime/useMediaModelChoice.js';
export { useCanvasPromptIntent } from './composer/runtime/useCanvasPromptIntent.js';
export type { CanvasPromptIntentPorts, CanvasPromptIntentResult } from './composer/runtime/useCanvasPromptIntent.js';
export { useLayerMentionSource } from './composer/runtime/useLayerMentionSource.js';
export { CanvasGenerateModelPill } from './composer/components/CanvasGenerateModelPill.js';
export { canvasChatContext } from './composer/model/chat-context.js';
export { CANVAS_CONTEXT_ID } from './composer/model/composer-chip.js';
export { COMPOSER_COPY } from './composer/model/composer-copy.js';
