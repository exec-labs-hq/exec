import type { useTaskAskAbout } from '../runtime/useTaskAskAbout.js';
import type { useConsoleCanvasComposer } from '../runtime/useConsoleCanvasComposer.js';
import type { useConsoleLibrary } from '../runtime/useConsoleLibrary.js';
import type { useConsoleComposerRuntime } from '../runtime/useConsoleComposerRuntime.js';
import type { useConsoleConversationCore } from '../runtime/useConsoleConversationCore.js';
import type { useConsoleConversationLifecycle } from '../runtime/useConsoleConversationLifecycle.js';
import type { useConsoleDocumentRuntime } from '../runtime/useConsoleDocumentRuntime.js';
import type { useConsoleHomeFlows } from '../runtime/useConsoleHomeFlows.js';
import type { usePlansAssembly } from '../runtime/usePlansAssembly.js';
import type { useConsoleRootState } from '../runtime/useConsoleRootState.js';
import type { useConsoleShellRuntime } from '../runtime/useConsoleShellRuntime.js';
import type { useConsoleWorkspaceCommands } from '../runtime/useConsoleWorkspaceCommands.js';
import type { useConsoleWorkspaceRuntime } from '../runtime/useConsoleWorkspaceRuntime.js';
import type { useConsoleReviewLauncher } from '../runtime/useConsoleReviewLauncher.js';
import type { useTerminalTabCommands } from '../../../../features/terminal/public.js';
import type { TaskPanelPresentation } from '../../../../features/tasks/public.js';
import type { useLiveTaskChatRenderer } from '../render/useLiveTaskChatRenderer.js';
import type { useWorkspaceTabContentRenderer } from '../render/useWorkspaceTabContentRenderer.js';
import type { useWorkspaceTabStripRenderer } from '../render/useWorkspaceTabStripRenderer.js';

/** Explicit feature ports assembled by the final Console composition only. */
export interface ConsoleCompositionPorts {
  canvasComposer: ReturnType<typeof useConsoleCanvasComposer>;
  composer: ReturnType<typeof useConsoleComposerRuntime>;
  conversation: ReturnType<typeof useConsoleConversationCore>;
  document: ReturnType<typeof useConsoleDocumentRuntime>;
  home: ReturnType<typeof useConsoleHomeFlows>;
  lifecycle: ReturnType<typeof useConsoleConversationLifecycle>;
  library: ReturnType<typeof useConsoleLibrary>;
  plans: ReturnType<typeof usePlansAssembly>;
  root: ReturnType<typeof useConsoleRootState>;
  /** Geometry the one personal composer must follow while the resource panel is open. */
  taskPanel: TaskPanelPresentation;
  /** Ask about this chips for the active personal chat's one composer. */
  revealTasksRequest?: number;
  askAbout: ReturnType<typeof useTaskAskAbout>;
  render: {
    renderLiveTaskChat: ReturnType<typeof useLiveTaskChatRenderer>;
    renderWorkspaceTabContent: ReturnType<typeof useWorkspaceTabContentRenderer>;
    renderWorkspaceTabStrip: ReturnType<typeof useWorkspaceTabStripRenderer>;
  };
  review: ReturnType<typeof useConsoleReviewLauncher>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
  workspaceCommands: ReturnType<typeof useConsoleWorkspaceCommands>;
}
