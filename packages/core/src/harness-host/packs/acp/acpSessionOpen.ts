/** ACP session creation/resumption and Canvas startup cleanup ownership. */

import {
  AdapterError,
  AdapterStartupCleanupError,
  type AdapterSessionReady,
  type CreateSessionRequest,
} from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { customAcpMcp } from '../../mcp/customMcpShapes.js';
import { execMcpForSession } from '../../mcp/execMcpForSession.js';
import { acpMcpServers } from '../../mcp/execMcpServer.js';
import { AcpStartupCleanupError, AcpTransportError } from '../../transport/acp.js';
import { applyAcpSessionPreferences, extractAcpCatalog } from './acpConfigCatalog.js';
import { DEFAULT_ACP_DIALECT } from './acpDialect.js';
import { resolveAcpCatalogModels } from './acpModelCatalog.js';
import { handleAcpPermissionRequest } from './acpPermissions.js';
import { handleAcpUnexpectedClose } from './acpPromptTurn.js';
import {
  handleAcpSessionUpdate,
  type AcpEventRuntimeContext,
  type AcpPackSession,
} from './acpSessionEvents.js';
import {
  openAcpConnection,
  setupAcpSession,
  toAcpAdapterError,
  type AcpConnection,
  type AcpConnectionCallbacks,
} from './acpSessionSetup.js';
import type { AcpDetectionLike, AcpPackDescriptor } from './acpPackAdapter.js';
import { AcpHistoryCleanupError, closeCanvasOwner, isCanvasSession, takeAcpHistoryCleanupError } from './canvasClosure.js';
import { installAcpSessionEffort } from './acpSessionEffort.js';
import { createAcpTranscriptState } from './transcriptMapper.js';
export async function openAcpPackSession<TDetection extends AcpDetectionLike>(params: {
  readonly descriptor: AcpPackDescriptor<TDetection>;
  readonly eventCtx: AcpEventRuntimeContext;
  readonly sessions: Map<string, AcpPackSession>;
  readonly request: CreateSessionRequest;
  readonly nativeSessionId: string | null;
  readonly executablePath?: string;
  readonly connectionFactory?: (
    request: CreateSessionRequest,
    callbacks: AcpConnectionCallbacks,
  ) => Promise<AcpConnection>;
}): Promise<AdapterSessionReady> {
  const { descriptor, eventCtx, sessions, request, nativeSessionId } = params;
  const dialect = descriptor.dialect ?? DEFAULT_ACP_DIALECT;
  const session: AcpPackSession = {
    execMcp: execMcpForSession(request, descriptor.harnessId),
    sessionId: request.sessionId,
    bindingGeneration: request.bindingGeneration,
    nativeSessionId,
    worktreePath: request.worktreePath,
    modelId: request.modelId ?? null,
    thoughtConfigId: null,
    currentEffort: null,
    replayingHistory: false,
    connectionGeneration: 0,
    connection: null,
    commands: new Map(),
    models: new Map(),
    assistantText: new Map(),
    toolLabels: new Map(),
    transcriptState: createAcpTranscriptState(),
    pendingPermissions: new Map(),
    pendingEvents: [],
    readyForEvents: false,
    activeTurnId: null,
    activeExecTurnId: null,
    activeTurnSettled: false,
    eventCounter: 0,
    eventEpoch: newEventEpoch(),
    prompting: false,
    steered: false,
    closed: false,
    transcriptProtocol: request.transcriptProtocol ?? 'v1',
    toolFree: request.sessionMode === 'tool_free_output',
    readOnly: request.filePolicy === 'read_only',
    ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
  };
  const canvas = isCanvasSession(session);
  if (canvas && sessions.has(request.sessionId)) {
    throw new AdapterError('invalid_request', 'This coding conversation is already connecting.', true);
  }
  if (canvas) sessions.set(session.sessionId, session);
  try {
    const mcpServers = [...acpMcpServers(session.execMcp), ...customAcpMcp(request, descriptor.harnessId)];
    const openWithEffort = async (options: {
      readonly effort: string | null | undefined;
      readonly resumeId: string | null;
      readonly customArgs?: readonly string[];
    }) => {
      const generation = (session.connectionGeneration ?? 0) + 1;
      session.connectionGeneration = generation;
      const callbacks: AcpConnectionCallbacks = {
        onSessionUpdate: (update) => generation === session.connectionGeneration
          ? handleAcpSessionUpdate(eventCtx, session, update) : undefined,
        onPermissionRequest: (permission) => generation === session.connectionGeneration
          ? handleAcpPermissionRequest(eventCtx, session, permission)
          : Promise.resolve({ outcome: { outcome: 'cancelled' } }),
        onClosed: () => {
          if (generation === session.connectionGeneration) handleAcpUnexpectedClose(eventCtx, sessions, session);
        },
      };
      const launchArgs = options.customArgs
        ?? (session.toolFree && dialect.toolFreeLaunchArgs
          ? dialect.toolFreeLaunchArgs
          : dialect.resolveLaunchArgs
            ? dialect.resolveLaunchArgs({
              baseArgs: descriptor.acpArgs,
              modelId: session.modelId ?? request.modelId ?? null,
              effort: options.effort ?? null,
              nativeSessionId: options.resumeId,
              toolFree: session.toolFree,
              ...(params.connectionFactory ? {} : { env: process.env }),
            })
            : descriptor.acpArgs);
      const connection = await openAcpConnection({
        command: params.executablePath ?? descriptor.defaultExecutable,
        args: launchArgs,
        logTag: descriptor.harnessId,
        request,
        callbacks,
        exitRequired: canvas || session.toolFree,
        dialect,
        initialEffort: options.effort ?? null,
        mcpServers,
        connectionFactory: params.connectionFactory,
      });
      return { connection, launchArgs };
    };

    const opened = await openWithEffort({ effort: null, resumeId: nativeSessionId });
    const connection = opened.connection;
    session.connection = connection;
    session.launchArgs = opened.launchArgs;
    const advertisedMcp = connection.client.initializeResult?.agentCapabilities?.mcpCapabilities;
    if (mcpServers.some(server => 'type' in server && server.type === 'http') && advertisedMcp?.http !== true) {
      throw new AdapterError('unsupported_capability', `${descriptor.displayName} does not support these connected tools.`);
    }
    const started = await setupAcpSession({
      client: connection.client,
      cwd: request.worktreePath,
      mcpServers: connection.mcpServers ?? mcpServers,
      nativeSessionId,
      displayName: descriptor.displayName,
      historyReplayState: session,
      dialect,
      ...(connection.env ? { env: connection.env } : {}),
    });
    session.nativeSessionId = started.nativeSessionId;
    const beforeCloseSession = dialect.beforeCloseSession;
    if (beforeCloseSession) {
      let cleanup: Promise<void> | undefined;
      connection.beforeClose = () => cleanup ??= beforeCloseSession(connection.client, started.nativeSessionId);
    }
    const initResult = connection.client.initializeResult ?? null;
    const rawCatalog = extractAcpCatalog({
      configOptions: started.response.configOptions ?? [],
      sessionModels: started.response.models ?? null,
      sessionModes: started.response.modes ?? null,
      initModels: dialect.extractInitModels?.(initResult) ?? [],
    });
    const resolvedModels = await resolveAcpCatalogModels(dialect, rawCatalog, {
      hasLaunchEffortSetter: Boolean(connection.setEffort || dialect.resolveLaunchArgs),
      supplement: !params.connectionFactory,
    });
    if (resolvedModels.length === 0 && dialect.emptyCatalogNeedsSignIn && !params.connectionFactory) {
      throw new AdapterError('needs_sign_in', `Sign in to ${descriptor.displayName}, then try again.`, true);
    }
    const catalog = {
      ...rawCatalog,
      models: resolvedModels,
      selectedModelId:
        rawCatalog.selectedModelId
        ?? resolvedModels.find((m) => m.isDefault)?.id
        ?? resolvedModels[0]?.id
        ?? null,
    };
    session.thoughtConfigId = catalog.thoughtConfigId;
    session.currentEffort = catalog.currentEffort;
    for (const model of catalog.models) session.models.set(model.id, model);
    for (const cmd of dialect.extractInitCommands?.(initResult, descriptor.harnessId) ?? []) {
      if (!session.commands.has(cmd.id)) session.commands.set(cmd.id, cmd);
    }
    const applied = await applyAcpSessionPreferences({
      client: connection.client,
      sessionId: started.nativeSessionId,
      displayName: descriptor.displayName,
      request,
      catalog,
      skipPlanModeWhenToolFree: dialect.skipPlanModeWhenToolFree,
      readOnlyLaunchEnforced: dialect.readOnlyLaunchEnforced
        || (session.toolFree && dialect.toolFreeLaunchEnforcesReadOnly),
    });
    session.modelId = applied.resolvedModelId;
    session.readOnlyContext = applied.readOnlyContext;
    session.thoughtConfigId = applied.thoughtConfigId;
    session.currentEffort =
      applied.currentEffort
      ?? (session.modelId ? session.models.get(session.modelId)?.defaultEffort ?? null : null);
    if (applied.refreshedEfforts && session.modelId) {
      const existing = session.models.get(session.modelId);
      if (existing) {
        session.models.set(session.modelId, {
          ...existing,
          efforts: [...applied.refreshedEfforts],
          ...(applied.currentEffort ? { defaultEffort: applied.currentEffort } : {}),
        });
      }
    }
    installAcpSessionEffort({
      session, sessions, connection, catalog, dialect, request,
      displayName: descriptor.displayName, mcpServers, openWithEffort,
    });
    if (session.closed) {
      throw new AcpTransportError(`${descriptor.displayName} stopped while the conversation was starting.`);
    }
    sessions.set(session.sessionId, session);
    const capabilities =
      catalog.models.length > 0 && descriptor.capabilities.modelSelection === 'native_default_only'
        ? { ...descriptor.capabilities, modelSelection: 'in_session' as const }
        : descriptor.capabilities;
    return {
      session,
      capabilities,
      models: [...session.models.values()],
      commands: [...session.commands.values()],
    };
  } catch (error) {
    session.closed = true;
    if (error instanceof AcpStartupCleanupError) session.retainedClose = error.cleanupClose;
    const cleanup = error instanceof AcpStartupCleanupError
      ? error.cleanupAttempt
      : closeCanvasOwner(session, descriptor.displayName);
    try {
      await cleanup;
    } catch (cleanupError) {
      if (cleanupError instanceof AcpHistoryCleanupError) {
        takeAcpHistoryCleanupError(session);
        throw cleanupError;
      }
      sessions.set(session.sessionId, session);
      throw new AdapterStartupCleanupError(
        `Exec could not finish closing this ${descriptor.displayName} conversation.`, session, cleanup,
      );
    }
    if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);
    throw toAcpAdapterError(
      error,
      descriptor.displayName,
      `Exec could not start a ${descriptor.displayName} conversation.`,
    );
  }
}
export async function closeUnregisteredAcpSession(session: AcpPackSession): Promise<void> {
  const connection = session.connection;
  connection?.client.close();
  await connection?.close();
  if (session.connection === connection) session.connection = null;
}
