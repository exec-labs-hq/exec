/** Connection-owned effort changes, including safe replacement of launch-configured peers. */
import type { CreateSessionRequest } from '../../adapter.js';
import { AcpStartupCleanupError, AcpTransportError } from '../../transport/acp.js';
import type { AcpCatalogResolution } from './acpConfigCatalog.js';
import { extractAcpCatalog } from './acpConfigCatalog.js';
import type { AcpDialect } from './acpDialect.js';
import { closeCanvasOwner } from './canvasClosure.js';
import { enforceAcpReadOnly } from './acpReadOnly.js';
import type { AcpPackSession } from './acpSessionEvents.js';
import { setupAcpSession, toAcpAdapterError, type AcpConnection } from './acpSessionSetup.js';
import type * as acp from '@agentclientprotocol/sdk';

export function installAcpSessionEffort(params: {
  session: AcpPackSession;
  sessions: Map<string, AcpPackSession>;
  connection: AcpConnection;
  catalog: AcpCatalogResolution;
  dialect: AcpDialect;
  request: CreateSessionRequest;
  displayName: string;
  mcpServers: acp.McpServer[];
  openWithEffort: (effort: string | null | undefined, resumeId: string | null) => Promise<AcpConnection>;
}): void {
  const { session, connection, dialect } = params;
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
      const previous = session.connection;
      // Fence every callback from the old peer before asking it to close.
      session.connectionGeneration = (session.connectionGeneration ?? 0) + 1;
      let retired = false;
      try {
        previous?.client.close();
        await previous?.close();
        session.connection = null;
        retired = true;
        const replacement = await params.openWithEffort(nextEffort, session.nativeSessionId);
        session.connection = replacement;
        const reopened = await setupAcpSession({
          client: replacement.client, cwd: params.request.worktreePath, mcpServers: params.mcpServers,
          nativeSessionId: session.nativeSessionId, displayName: params.displayName, dialect,
          historyReplayState: session, env: replacement.env,
        });
        session.nativeSessionId = reopened.nativeSessionId;
        if (session.modelId && !params.catalog.modelConfigId && !dialect.launchesWithModel) {
          await replacement.client.setSessionModel?.(session.nativeSessionId, session.modelId);
        }
        await enforceAcpReadOnly({
          client: replacement.client, sessionId: session.nativeSessionId, displayName: params.displayName,
          catalog: extractAcpCatalog({ configOptions: reopened.response.configOptions ?? [],
            sessionModes: reopened.response.modes, initModels: [] }),
          wantsPlanMode: session.readOnly === true,
          readOnlyRequired: session.readOnly === true,
          launchEnforced: dialect.readOnlyLaunchEnforced === true
            || (session.toolFree && dialect.toolFreeLaunchEnforcesReadOnly === true),
        });
        if (session.closed) throw new AcpTransportError(`${params.displayName} stopped while reconnecting.`);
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
