/** ACP peer contracts shared by session admission, startup and reconnect owners. */
import type * as acp from '@agentclientprotocol/sdk';
import type { AcpSessionModelsState } from './acpConfigCatalog.js';

export type AcpSessionResponseWithModels = (
  | acp.NewSessionResponse
  | acp.ResumeSessionResponse
  | acp.LoadSessionResponse
) & {
  readonly models?: AcpSessionModelsState | null;
};

export interface AcpClientLike {
  readonly initializeResult?: acp.InitializeResponse | null;
  newSession(request: acp.NewSessionRequest): Promise<acp.NewSessionResponse>;
  resumeSession(request: acp.ResumeSessionRequest): Promise<acp.ResumeSessionResponse>;
  loadSession?(request: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse>;
  authenticate?(methodId: string): Promise<acp.AuthenticateResponse>;
  setConfigOption?(request: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse>;
  setSessionModel?(sessionId: string, modelId: string): Promise<unknown>;
  setSessionMode?(sessionId: string, modeId: string): Promise<acp.SetSessionModeResponse>;
  prompt(request: acp.PromptRequest): Promise<acp.PromptResponse>;
  cancel(sessionId: string): Promise<void>;
  deleteSession?(sessionId: string): Promise<void>;
  close(error?: unknown): void;
}

export interface AcpConnection {
  readonly client: AcpClientLike;
  readonly mcpServers?: acp.McpServer[];
  readonly env?: Readonly<Record<string, string>>;
  readonly setEffort?: (effort: string) => void;
  beforeClose?: () => Promise<void>;
  close(): Promise<void>;
}

export interface AcpConnectionCallbacks {
  readonly onSessionUpdate: (update: acp.SessionNotification) => void | Promise<void>;
  readonly onPermissionRequest: (
    request: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly onClosed: () => void;
}

