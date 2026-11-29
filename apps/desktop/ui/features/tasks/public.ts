export { LiveTaskChat } from './components/LiveTaskChat.js';
export { TaskComposer } from './components/TaskComposer.js';
export { useTaskRuntime } from './hooks/useTaskRuntime.js';
export { useTaskState } from './hooks/useTaskState.js';
export { useTaskHarnessSession } from './runtime/useTaskHarnessSession.js';
export { selectActiveTask } from './model/selectActiveTask.js';
export type { LiveTaskChatProps, TaskForkRequest } from './components/LiveTaskChat.js';
export type {
  TaskRuntimeNavigationPort,
  TaskRuntimeStatePort,
  TaskRuntimeWorkspacePort,
  TaskOpenOutcome,
} from './hooks/useTaskRuntime.js';
export type { TaskRuntimeState } from './hooks/useTaskState.js';
export type { TaskState } from './model/task-state.js';
export type {
  TaskComposerHomeEntry,
  TaskComposerProps,
  TaskComposerRuntimeProps,
} from './components/TaskComposer.js';
export type { ActiveTaskSelection } from './model/selectActiveTask.js';
export type {
  PersonalResourceOpenPort,
  PersonalResourceOpenRequest,
} from './model/personal-types.js';
export { TaskPage, CLOSED_PANEL_PRESENTATION } from './screens/TaskPage.js';
export type { TaskPageProps, TaskPanelPresentation } from './screens/TaskPage.js';
export type {
  PanelCloseGuard,
  PanelInventoryItem,
  PanelInventoryPort,
  PanelResolveResult,
  PanelResourceResolverPort,
} from './model/resource-panel-ports.js';
export type { PanelClaim, PanelEntry, PanelResourceRef } from './model/resource-panel-types.js';
export type { ResourceViewerContext } from './components/TaskResourcePanel.js';
export { createPersonalResourceResolver } from './runtime/personal-resource-resolver.js';
export { createPersonalResourceInventory } from './runtime/personal-resource-inventory.js';
export type { PanelLifecycle } from './model/resource-panel-lifecycle.js';
export type { TaskViewerContext } from './screens/TaskResourceSurface.js';
export { clearPersonalFocus, publishPersonalFocus } from './model/personal-focus.js';
export type { PersonalBotBinding } from './components/PersonalBotHeader.js';

export { PersonalBotIdentityDialog } from './components/PersonalBotIdentityDialog.js';
export { BotCreationProvider, useBotCreation } from './components/BotCreationProvider.js';
export { useInlineBotCreation } from './runtime/useInlineBotCreation.js';
export type { BotCreationOrigin } from './runtime/usePersonalBotCreation.js';
export { BotProjectPicker } from './components/BotProjectPicker.js';
