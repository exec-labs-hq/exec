/**
 * ACP connection opening, session setup negotiation, and non-interactive auth retry.
 */

import * as acp from '@agentclientprotocol/sdk';

import { AdapterError, type CreateSessionRequest } from '../../adapter.js';
import {
  AcpChildProcess,
  AcpClient,
  AcpStartupCleanupError,
  AcpTransportError,
} from '../../transport/acp.js';
import type { AcpSessionModelsState } from './acpConfigCatalog.js';
import {
  buildAcpChildEnvironment,
  isTerminalAuthMethod,
  type AcpDialect,
} from './acpDialect.js';
import { prepareLoginShellEnvironment } from '../../transport/loginShellEnv.js';
import { classifyVendorFailure } from '../../vendorErrorMessage.js';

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
  close(error?: unknown): void;
}

export interface AcpConnection {
  readonly client: AcpClientLike;
  readonly env?: Readonly<Record<string, string>>;
  readonly setEffort?: (effort: string) => void;
  close(): Promise<void>;
}

export interface AcpConnectionCallbacks {
  readonly onSessionUpdate: (update: acp.SessionNotification) => void | Promise<void>;
  readonly onPermissionRequest: (
    request: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly onClosed: () => void;
}

export async function openAcpConnection(params: {
  readonly command: string;
  readonly args: readonly string[];
  readonly logTag: string;
  readonly request: CreateSessionRequest;
  readonly callbacks: AcpConnectionCallbacks;
  readonly exitRequired: boolean;
  readonly dialect?: AcpDialect;
  readonly initialEffort?: string | null;
  readonly connectionFactory?: (
    request: CreateSessionRequest,
    callbacks: AcpConnectionCallbacks,
  ) => Promise<AcpConnection>;
}): Promise<AcpConnection> {
  if (params.connectionFactory) {
    return params.connectionFactory(params.request, params.callbacks);
  }
  await prepareLoginShellEnvironment();
  const childEnv = buildAcpChildEnvironment(
    params.request.planningEnvironment,
    params.dialect,
    undefined,
    params.initialEffort,
  );
  let child: AcpChildProcess;
  try {
    child = new AcpChildProcess({
      command: params.command, args: params.args, cwd: params.request.worktreePath,
      env: childEnv.env,
      onExit: childEnv.cleanup,
      ...(childEnv.scrubEnvKeys ? { scrubEnvKeys: childEnv.scrubEnvKeys } : {}),
      logTag: params.logTag,
      exitRequired: true,
    });
  } catch (error) {
    childEnv.cleanup?.();
    throw error;
  }
  // The child owns its config files until physical exit, including SDK EOF/error paths.

  try {
    const client = await AcpClient.connect({
      stream: child.stream,
      onSessionUpdate: params.callbacks.onSessionUpdate,
      onPermissionRequest: params.callbacks.onPermissionRequest,
      onClosed: () => {
        params.callbacks.onClosed();
        // SDK EOF does not prove exit. Reap the captured child even before session binding.
        void child.close().catch(() => { /* The connection retains this owner for explicit close. */ });
      },
      outputFlowControl: child,
    });
    return {
      client,
      ...(childEnv.env ? { env: childEnv.env } : {}),
      ...(childEnv.setEffort ? { setEffort: childEnv.setEffort } : {}),
      close: async () => {
        client.close();
        await child.close();
      },
    };
  } catch (error) {
    const attempt = child.close();
    try {
      await attempt;
    } catch {
      throw new AcpStartupCleanupError(
        'Exec could not finish closing this coding conversation.',
        () => child.close(),
        attempt,
      );
    }
    throw error;
  }
}

export async function setupAcpSession(params: {
  readonly client: AcpClientLike;
  readonly cwd: string;
  readonly mcpServers: acp.McpServer[];
  readonly nativeSessionId: string | null;
  readonly displayName: string;
  readonly dialect?: AcpDialect;
  readonly env?: NodeJS.ProcessEnv;
  readonly historyReplayState?: { replayingHistory?: boolean };
}): Promise<{ nativeSessionId: string; response: AcpSessionResponseWithModels }> {
  const { client, cwd, mcpServers, nativeSessionId, displayName, dialect } = params;

  const attempt = async (): Promise<{ nativeSessionId: string; response: AcpSessionResponseWithModels }> => {
    if (nativeSessionId === null) {
      const created = await client.newSession({ cwd, mcpServers });
      if (!created || !created.sessionId) {
        throw new AcpTransportError(`${displayName} did not create a conversation.`);
      }
      return { nativeSessionId: created.sessionId, response: created };
    }

    const caps = client.initializeResult?.agentCapabilities;
    const hasCaps = caps !== undefined && caps !== null;
    const canLoad = Boolean(caps?.loadSession) && typeof client.loadSession === 'function';
    const hasResumeCap = Boolean(
      caps && 'sessionCapabilities' in caps
      && caps.sessionCapabilities
      && typeof caps.sessionCapabilities === 'object'
      && 'resume' in caps.sessionCapabilities
      && caps.sessionCapabilities.resume != null,
    );
    const canResume = !hasCaps || hasResumeCap;

    const loadHistory = async () => {
      if (params.historyReplayState) params.historyReplayState.replayingHistory = true;
      try {
        return await client.loadSession!({ sessionId: nativeSessionId, cwd, mcpServers });
      } finally {
        if (params.historyReplayState) params.historyReplayState.replayingHistory = false;
      }
    };
    const reopened = (dialect?.resumePreference === 'load' && canLoad)
      ? await loadHistory()
      : canResume
        ? await client.resumeSession({ sessionId: nativeSessionId, cwd, mcpServers })
        : canLoad
          ? await loadHistory()
          : await client.resumeSession({ sessionId: nativeSessionId, cwd, mcpServers });

    if (!reopened) {
      throw new AcpTransportError(`${displayName} did not reopen this conversation.`);
    }
    return { nativeSessionId, response: reopened };
  };

  try {
    return await attempt();
  } catch (error) {
    if (!isAcpAuthRequiredError(error)) throw error;
    const advertised = (client.initializeResult?.authMethods ?? []).filter(
      (method) => !isTerminalAuthMethod(method),
    );
    const chosenId = dialect?.selectAuthMethod?.(advertised, params.env ?? process.env);
    const validMethod = chosenId ? advertised.find((method) => method.id === chosenId) : undefined;
    if (!validMethod || typeof client.authenticate !== 'function') {
      throw new AdapterError('needs_sign_in', `Sign in to ${displayName}, then try again.`, true);
    }
    try {
      await Promise.race([
        client.authenticate(validMethod.id),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            reject(new AdapterError('needs_sign_in', `Sign in to ${displayName}, then try again.`, true));
          }, 5_000);
          timer.unref?.();
        }),
      ]);
      return await attempt();
    } catch (retryError) {
      if (isAcpAuthRequiredError(retryError)) {
        throw new AdapterError('needs_sign_in', `Sign in to ${displayName}, then try again.`, true);
      }
      throw retryError;
    }
  }
}

export function isAcpAuthRequiredError(error: unknown): boolean {
  if (error instanceof acp.RequestError && error.code === -32000) return true;
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === -32000);
}

export function extractAcpErrorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const parts: string[] = [];
  if ('data' in error && error.data && typeof error.data === 'object') {
    if ('details' in error.data && typeof error.data.details === 'string') parts.push(error.data.details);
    if ('message' in error.data && typeof error.data.message === 'string') parts.push(error.data.message);
    if ('error' in error.data && typeof error.data.error === 'string') parts.push(error.data.error);
  }
  if ('message' in error && typeof error.message === 'string') parts.push(error.message);
  return parts.join(' ');
}

export function toAcpAdapterError(
  error: unknown,
  displayName: string,
  fallback: string,
): AdapterError {
  if (error instanceof AdapterError) return error;
  if (error instanceof AcpTransportError) {
    return new AdapterError('native_protocol_error', error.message, true);
  }
  const rawText = extractAcpErrorText(error);
  if (isAcpAuthRequiredError(error) && !/\b(?:403\b|subscription|upgrade your plan|plan does not include|credit balance|insufficient|billing)\b/i.test(rawText)) {
    const classified = classifyVendorFailure(rawText, displayName, `Sign in to ${displayName}, then try again.`);
    const genericAuth = /^(?:authentication required|unauthorized|unauthenticated)\.?$/i.test(classified.message);
    return new AdapterError(
      'needs_sign_in',
      genericAuth ? `Sign in to ${displayName}, then try again.` : classified.message,
      true,
    );
  }
  const classified = classifyVendorFailure(rawText, displayName, fallback);
  return new AdapterError(classified.code, classified.message, classified.retryable);
}
