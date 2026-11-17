/**
 * Reusable ACP HarnessAdapter engine shared across ACP-capable managed agents.
 */

import {
  AdapterError,
  type AdapterEventSink,
  type AdapterSession,
  type AdapterSessionReady,
  type CreateSessionRequest,
  type DetectRequest,
  type FlowControlledAdapterEventSink,
  type HarnessAdapter,
  type ResumeSessionRequest,
  type TurnDispatchContext,
} from '../../adapter.js';
import type {
  HarnessCapabilities,
  HarnessCommand,
  HarnessConfigurationTarget,
  HarnessInventoryItem,
} from '../../protocol.js';
import { TranscriptEmitter, type ArtifactContentClient } from '../../transcriptV2.js';
import { DEFAULT_ACP_DIALECT, type AcpDialect } from './acpDialect.js';
import { respondToAcpInteraction } from './acpPermissions.js';
import { dispatchAcpPromptTurn } from './acpPromptTurn.js';
import {
  emitAcpSessionEvent,
  type AcpEventRuntimeContext,
  type AcpPackSession,
} from './acpSessionEvents.js';
import { openAcpPackSession } from './acpSessionOpen.js';
import {
  toAcpAdapterError,
  type AcpConnection,
  type AcpConnectionCallbacks,
} from './acpSessionSetup.js';
import { closeCanvasOwner, isCanvasSession, takeAcpHistoryCleanupError } from './canvasClosure.js';
import {
  AcpTranscriptMapper,
  type AcpTranscriptDescriptor,
} from './transcriptMapper.js';

export interface AcpDetectionLike {
  readonly installed: boolean;
  readonly version?: string;
  readonly failure?: string;
}

export interface AcpPackDescriptor<TDetection extends AcpDetectionLike> {
  readonly harnessId: string;
  readonly displayName: string;
  readonly adapterVersion: string;
  readonly defaultExecutable: string;
  readonly acpArgs: readonly string[];
  readonly capabilities: HarnessCapabilities;
  readonly transcript: AcpTranscriptDescriptor;
  readonly dialect?: AcpDialect;
  readonly notInstalledDetail?: string;
  readonly detect: (options: { executablePath?: string }) => Promise<TDetection>;
  readonly configurationTargets: (detection: TDetection) => HarnessConfigurationTarget[];
}

export interface AcpPackAdapterOptions<TDetection extends AcpDetectionLike> {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  readonly detectFn?: (request: DetectRequest) => Promise<TDetection>;
  readonly connectionFactory?: (
    request: CreateSessionRequest,
    callbacks: AcpConnectionCallbacks,
  ) => Promise<AcpConnection>;
}

export class AcpPackAdapter<TDetection extends AcpDetectionLike = AcpDetectionLike>
implements HarnessAdapter {
  readonly harnessId: string;
  readonly adapterVersion: string;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;
  readonly supportsToolFreeOutput = true as const;

  private readonly sessions = new Map<string, AcpPackSession>();
  private readonly eventCtx: AcpEventRuntimeContext;

  constructor(
    private readonly descriptor: AcpPackDescriptor<TDetection>,
    private readonly options: AcpPackAdapterOptions<TDetection>,
  ) {
    this.harnessId = descriptor.harnessId;
    this.adapterVersion = descriptor.adapterVersion;
    const transcript = new TranscriptEmitter(options.emit, options.emitV2);
    const transcriptMapper = new AcpTranscriptMapper(
      descriptor.transcript,
      options.emit,
      options.emitV2,
      options.content,
    );
    this.eventCtx = {
      harnessId: descriptor.harnessId,
      displayName: descriptor.displayName,
      toolFallbackLabel: descriptor.transcript.toolFallbackLabel,
      dialect: descriptor.dialect ?? DEFAULT_ACP_DIALECT,
      emitLegacy: options.emit,
      transcript,
      transcriptMapper,
      closeSession: (session) => this.close(session),
    };
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? this.descriptor.detect)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: this.harnessId,
      displayName: this.descriptor.displayName,
      tier: 'A' as const,
      adapterVersion: this.adapterVersion,
      capabilities: this.descriptor.capabilities,
      configuration: this.descriptor.configurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: detection.failure ? 'error' : 'not_installed',
        readinessDetail:
          detection.failure
          ?? this.descriptor.notInstalledDetail
          ?? `Install ${this.descriptor.displayName} to use it in Exec.`,
        models: [],
      };
    }
    return {
      ...base,
      detected: true,
      ...(detection.version ? { version: detection.version } : {}),
      readiness: 'ready',
      models: [],
    };
  }

  create(request: CreateSessionRequest): Promise<AdapterSessionReady> {
    return openAcpPackSession({
      descriptor: this.descriptor,
      eventCtx: this.eventCtx,
      sessions: this.sessions,
      request,
      nativeSessionId: null,
      executablePath: this.options.executablePath,
      connectionFactory: this.options.connectionFactory,
    });
  }

  resume(request: ResumeSessionRequest): Promise<AdapterSessionReady> {
    return openAcpPackSession({
      descriptor: this.descriptor,
      eventCtx: this.eventCtx,
      sessions: this.sessions,
      request,
      nativeSessionId: request.nativeSessionId,
      executablePath: this.options.executablePath,
      connectionFactory: this.options.connectionFactory,
    });
  }

  bound(session: AdapterSession): void {
    // Same object created by `open`, before `sessions` may drop it on early exit.
    const bound = this.sessions.get(session.sessionId) ?? (session as AcpPackSession);
    if (bound.readyForEvents) return;
    bound.readyForEvents = true;
    for (const pending of bound.pendingEvents.splice(0)) {
      emitAcpSessionEvent(this.eventCtx, bound, pending.eventId, pending.event, pending.runtime, pending.bindingExit);
    }
  }

  async send(session: AdapterSession, exactText: string, context?: TurnDispatchContext): Promise<void> {
    await dispatchAcpPromptTurn(this.eventCtx, this.require(session), exactText, context);
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    const native = bound.commands.get(command.id);
    if (!native || !native.executable) {
      throw new AdapterError('unsupported_capability', `That ${this.descriptor.displayName} command is no longer available.`);
    }
    const text = !argumentText ? native.slash : `${native.slash} ${argumentText}`;
    await dispatchAcpPromptTurn(this.eventCtx, bound, text, context);
  }

  async respond(session: AdapterSession, nativeRequestId: string, response: Record<string, unknown>): Promise<void> {
    respondToAcpInteraction(this.require(session), this.descriptor.displayName, nativeRequestId, response);
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    if (!bound.nativeSessionId) {
      throw new AdapterError('unknown_session', `This ${this.descriptor.displayName} conversation is not ready yet.`, true);
    }
    try {
      await bound.connection?.client.cancel(bound.nativeSessionId);
    } catch (error) {
      throw toAcpAdapterError(error, this.descriptor.displayName, `${this.descriptor.displayName} could not stop the current task.`);
    }
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound !== session) return;
    const historyFailure = takeAcpHistoryCleanupError(bound);
    if (historyFailure) {
      this.sessions.delete(bound.sessionId);
      throw historyFailure;
    }
    const canvas = isCanvasSession(bound);
    if (bound.closed && !canvas && !bound.connection && !bound.retainedClose) {
      this.sessions.delete(bound.sessionId);
      return;
    }
    bound.closed = true;
    bound.prompting = false;
    bound.activeTurnId = null;
    bound.activeExecTurnId = null;
    for (const pending of bound.pendingPermissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    bound.pendingPermissions.clear();
    try {
      await closeCanvasOwner(bound, this.descriptor.displayName);
    } catch (error) {
      takeAcpHistoryCleanupError(bound);
      throw error;
    } finally {
      if (!bound.connection && !bound.retainedClose && this.sessions.get(bound.sessionId) === bound) {
        this.sessions.delete(bound.sessionId);
      }
    }
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? this.descriptor.detect)({
      executablePath: this.options.executablePath,
    });
    const target = this.descriptor.configurationTargets(detection).find((c) => c.id === targetId);
    if (!target) {
      throw new AdapterError('invalid_request', `That ${this.descriptor.displayName} setting is not available.`);
    }
    return target;
  }

  private require(session: AdapterSession): AcpPackSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError('unknown_session', `This conversation is no longer connected to ${this.descriptor.displayName}.`, true);
    }
    return bound;
  }
}
