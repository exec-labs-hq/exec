import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { createHarnessSession } from '../../../platform/tauri/harness/sessions.js';

export type TaskSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;
export interface TaskSessionTicket {
  current: () => boolean;
  assertCurrent: () => void;
  /** A deliberate message in an already selected, owned live chat. */
  liveMessage?: boolean;
}
export interface TaskSessionPorts {
  userId: string | null;
  navigationKey: string;
  captureNavigation: () => { current: () => boolean };
  activeTaskConversationId: string | null;
  activeTaskConversationRef: MutableRefObject<string | null>;
  activeTaskReady: TaskSessionReady | undefined;
  activeTaskSnapshot: HarnessConversationSnapshot | undefined;
  harnessReadyByConversation: MutableRefObject<Record<string, TaskSessionReady>>;
  refreshTasks: (isCurrent?: () => boolean) => Promise<void>;
  resumeManagedConversation: (conversationId: string) => Promise<TaskSessionReady>;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setRouteDirect: (route: string) => void;
  setTaskWorkspaceError: Dispatch<SetStateAction<string | null>>;
  taskPendingReadyRef: MutableRefObject<TaskSessionReady | null>;
}
