import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { createHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import type { TaskVoiceReceipt } from '../model/task-voice-receipt.js';

export type TaskSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;
export interface TaskSessionTicket {
  current: () => boolean;
  assertCurrent: () => void;
  /** A deliberate message in an already selected, owned live chat. */
  liveMessage?: boolean;
  /** Spoken delivery must never activate or take ownership of the visible composer. */
  background?: boolean;
  /** Canonical UUID captured for one spoken admission; native validates it again. */
  deliveryId?: string;
  voiceReceipt?: TaskVoiceReceipt;
  /** The engine that accepted preparation; native refuses delivery after it has been replaced. */
  engine?: { expectedHarnessId: string; expectedModelId: string | null; expectedBindingGeneration: number };
}
export interface TaskSessionPorts {
  userId: string | null;
  navigationKey: string;
  captureNavigation: () => { current: () => boolean };
  activeTaskConversationId: string | null;
  activeTaskPurpose?: 'personal' | null;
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
