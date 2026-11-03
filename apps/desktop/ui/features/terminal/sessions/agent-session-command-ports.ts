import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { createHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import type { TerminalAgentCatalogItem } from '../../../platform/tauri/terminal/catalog.js';
import type { TerminalPromptAgent } from '../model/prompt.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;

export interface AgentSessionCommandPorts {
  recordThreadUse?: (threadId: string) => Promise<void>;
  captureExplicitThreadAction?: () => { current: () => boolean; recordThreadUse: (threadId: string) => Promise<void> };
  activeRepositoryId: string | null;
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  createTerminalSessionId: () => string;
  harnessReadyByConversation: MutableRefObject<Record<string, HarnessSessionReady>>;
  terminalAgents: readonly Pick<TerminalAgentCatalogItem, 'id' | 'enabled' | 'readiness' | 'displayName' | 'icon' | 'acceptsLaunchPrompt'>[];
  prefillTerminalAgentPrompt: (agent: TerminalPromptAgent, prompt: string, threadId?: string | null, submit?: boolean) => Promise<void>;
  openThreadWorkspace: (threadId: string) => void;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
  workspaceThreads: readonly Thread[];
}
