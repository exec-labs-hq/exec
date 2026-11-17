/** Connection-owned effort changes, including safe replacement of launch-configured peers. */
import type { CreateSessionRequest } from '../../adapter.js';
import { AcpStartupCleanupError, AcpTransportError } from '../../transport/acp.js';
import type { AcpCatalogResolution } from './acpConfigCatalog.js';
import { extractAcpCatalog } from './acpConfigCatalog.js';
import type { AcpDialect } from './acpDialect.js';
import { closeCanvasOwner } from './canvasClosure.js';
import { enforceAcpReadOnly } from './acpReadOnly.js';
import type { AcpPackSession } from './acpSessionEvents.js';
import { extractAcpErrorText, setupAcpSession, toAcpAdapterError, type AcpConnection } from './acpSessionSetup.js';
import type * as acp from '@agentclientprotocol/sdk';

export interface AcpConnectionReopener {
  (options: {
    readonly effort: string | null | undefined;
    readonly resumeId: string | null;
    readonly customArgs?: readonly string[];
  }): Promise<{ connection: AcpConnection; launchArgs: readonly string[] }>;
}

async function replaceAcpSessionConnection(params: {
  session: AcpPackSession;
  catalog: AcpCatalogResolution;
  dialect: AcpDialect;
  request: CreateSessionRequest;
  displayName: string;
  mcpServers: acp.McpServer[];
  openConnection: AcpConnectionReopener;
  effort: string | null | undefined;
  customArgs?: readonly string[];
}): Promise<void> {
  const { session, catalog, dialect, request, displayName, mcpServers } = params;
  if (!session.nativeSessionId) return;
  const previous = session.connection;
  // Fence every callback from the old peer before asking it to close.
  session.connectionGeneration = (session.connectionGeneration ?? 0) + 1;
  previous?.client.close();
  await previous?.close();
  session.connection = null;
  const opened = await params.openConnection({
    effort: params.effort,
    resumeId: session.nativeSessionId,
    customArgs: params.customArgs,
  });
  session.connection = opened.connection;
  session.launchArgs = opened.launchArgs;
  const reopened = await setupAcpSession({
    client: opened.connection.client, cwd: request.worktreePath,
    mcpServers: opened.connection.mcpServers ?? mcpServers,
    nativeSessionId: session.nativeSessionId, displayName, dialect,
    historyReplayState: session, env: opened.connection.env,
  });
  session.nativeSessionId = reopened.nativeSessionId;
  const reopenedCatalog = extractAcpCatalog({
    configOptions: reopened.response.configOptions ?? [],
    sessionModes: reopened.response.modes,
    initModels: [],
  });
  if (session.modelId) {
    if (reopenedCatalog.modelConfigId && reopenedCatalog.selectedModelId !== session.modelId) {
      await opened.connection.client.setConfigOption?.({
        sessionId: session.nativeSessionId,
        configId: reopenedCatalog.modelConfigId,
        value: session.modelId,
      });
    } else if (!catalog.modelConfigId && !dialect.launchesWithModel) {
      await opened.connection.client.setSessionModel?.(session.nativeSessionId, session.modelId);
    }
  }
  await enforceAcpReadOnly({
    client: opened.connection.client, sessionId: session.nativeSessionId, displayName,
    catalog: reopenedCatalog,
    wantsPlanMode: session.readOnly === true,
    readOnlyRequired: session.readOnly === true,
    launchEnforced: dialect.readOnlyLaunchEnforced === true
      || (session.toolFree && dialect.toolFreeLaunchEnforcesReadOnly === true),
  });
  if (session.closed) throw new AcpTransportError(`${displayName} stopped while reconnecting.`);
}

export function installAcpSessionEffort(params: {
  session: AcpPackSession;
  sessions: Map<string, AcpPackSession>;
  connection: AcpConnection;
  catalog: AcpCatalogResolution;
  dialect: AcpDialect;
  request: CreateSessionRequest;
  displayName: string;
  mcpServers: acp.McpServer[];
  openWithEffort: AcpConnectionReopener;
}): void {
  const { session, connection, dialect } = params;
  if (dialect.resolvePromptRetryArgs) {
    session.recoverPromptConnection = async (error: unknown): Promise<boolean> => {
      if (session.closed || !session.nativeSessionId) return false;
      const nextArgs = dialect.resolvePromptRetryArgs?.({
        errorText: extractAcpErrorText(error),
        modelId: session.modelId,
        knownModelIds: new Set(session.models.keys()),
        currentArgs: session.launchArgs ?? [],
      });
      if (!nextArgs) return false;
      try {
        await replaceAcpSessionConnection({
          session,
          catalog: params.catalog,
          dialect,
          request: params.request,
          displayName: params.displayName,
          mcpServers: params.mcpServers,
          openConnection: params.openWithEffort,
          effort: session.currentEffort,
          customArgs: nextArgs,
        });
        return true;
      } catch {
        return false;
      }
    };
  }
  if (session.thoughtConfigId) return;
  if (connection.setEffort) {
    const setEffort = connection.setEffort;
    session.applySessionEffort = async (nextEffort) => {
      const active = session.modelId ? session.models.get(session.modelId) : undefined;
      if (active?.efforts?.length && !active.efforts.some((e) => e.id === nextEffort)) return;
      setEffort(nextEffort);
      if (session.nativeSessionId && session.modelId && session.connection) {
        await session.connection.client.setSessionModel?.(session.nativeSessionId, session.modelId);
      }
      session.currentEffort = nextEffort;
    };
  } else if (dialect.resolveLaunchArgs) {
    session.applySessionEffort = async (nextEffort) => {
      const active = session.modelId ? session.models.get(session.modelId) : undefined;
      if (active && !active.efforts?.some((e) => e.id === nextEffort)) return;
      if (!session.nativeSessionId) return;
      let retired = false;
      try {
        retired = true;
        await replaceAcpSessionConnection({
          session,
          catalog: params.catalog,
          dialect,
          request: params.request,
          displayName: params.displayName,
          mcpServers: params.mcpServers,
          openConnection: params.openWithEffort,
          effort: nextEffort,
        });
        session.currentEffort = nextEffort;
      } catch (error) {
        session.closed = true;
        session.connectionGeneration = (session.connectionGeneration ?? 0) + 1;
        for (const pending of session.pendingPermissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
        session.pendingPermissions.clear();
        if (error instanceof AcpStartupCleanupError) session.retainedClose = error.cleanupClose;
        if (retired) {
          try { await closeCanvasOwner(session, params.displayName); } catch { /* retain the exact owner for manual close */ }
        }
        if (session.connection || session.retainedClose) params.sessions.set(session.sessionId, session);
        else if (params.sessions.get(session.sessionId) === session) params.sessions.delete(session.sessionId);
        throw toAcpAdapterError(error, params.displayName, `${params.displayName} could not change reasoning effort. Start a new conversation.`);
      }
    };
  }
}
