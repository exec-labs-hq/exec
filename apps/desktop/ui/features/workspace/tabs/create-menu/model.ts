export interface WorkspaceTabCreateMenuTarget {
  x: number;
  y: number;
}

export interface WorkspaceTabCreateMenuProps {
  target: WorkspaceTabCreateMenuTarget | null;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewBrowser: () => void;
  onNewCanvas: () => void;
  onNewArtifact?: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /** False outside a repository thread, where native rejects terminal creation. */
  canUseTerminals?: boolean;
}
