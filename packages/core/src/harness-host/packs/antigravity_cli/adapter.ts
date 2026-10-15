/**
 * Antigravity CLI's documented one-shot integration.
 *
 * The CLI documents `agy -p`, but does not expose an ACP or other structured
 * interactive protocol. Each task is therefore one bounded native process,
 * not a synthetic persistent terminal conversation. Native permission settings
 * are preserved exactly as the person configured them in Antigravity.
 */

import type { ProcessResult } from '../../../reliability/processSupervisor.js';
import { AdapterError } from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import type {
  AdapterEventSink,
  AdapterEvent,
  AdapterSession,
  AdapterSessionReady,
  CreateSessionRequest,
  DetectRequest,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
  ResumeSessionRequest,
  TurnDispatchContext,
} from '../../adapter.js';
import type {
  HarnessCommand,
  HarnessConfigurationTarget,
  HarnessEvent,
  HarnessInventoryItem,
} from '../../protocol.js';
import { runBatchProcess, type BatchProcessRequest, type BatchProcessRunner } from '../../transport/batch.js';
import type { ChildExitOwner } from '../../transport/childExitOwner.js';
import type { SpawnFn } from '../../transport/childProcessChannel.js';
import { canvasBatchInstructions, canvasBatchServer, runCanvasBatch } from '../../mcp/canvasBatchSession.js';
import type { ArtifactContentClient } from '../../transcriptV2.js';
import {
  ProcessBatchTranscriptMapper,
  type ProcessBatchTurn,
} from '../process_batch/index.js';
import {
  execMcpChildEnvironment,
  execMcpFromEnv,
  browserToolDeveloperInstructions,
  type ExecMcpServer,
} from '../../mcp/execMcpServer.js';
import { ANTIGRAVITY_CLI_CAPABILITIES } from './capabilities.js';
import {
  ANTIGRAVITY_CLI_ADAPTER_VERSION,
  ANTIGRAVITY_CLI_HARNESS_ID,
  ANTIGRAVITY_CLI_PROMPT_FLAG,
} from './protocol.js';
import {
  antigravityCliConfigurationTargets,
  detectAntigravityCli,
  type AntigravityCliDetection,
} from './settings.js';

const BATCH_POLICY = {
  inactivityTimeoutMs: 120_000,
  hardTimeoutMs: 15 * 60_000,
  cancelGraceMs: 2_000,
  reapTimeoutMs: 2_000,
  outputLimitBytes: 256 * 1024,
} as const;
const MAX_VISIBLE_OUTPUT_CHARS = 120_000;
const ANSI_ESCAPE_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');

interface AntigravityCliSession extends AdapterSession {
  nativeSessionId: string | null;
  modelId: string | null;
  activeRun: Promise<void> | null;
  abort: AbortController | null;
  eventCounter: number;
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  activeExecTurnId: string | null;
  readonly transcriptProtocol: 'v1' | 'v2';
  closed: boolean;
  /** Canvas only: the scoped descriptor and the physical owner of the current task child. */
  readonly canvas: ExecMcpServer | null;
  childOwner: ChildExitOwner | null;
}

export interface AntigravityCliAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  readonly detectFn?: (request: DetectRequest) => Promise<AntigravityCliDetection>;
  readonly runBatch?: BatchProcessRunner;
  /** Canvas task children only; tests inject a fake so no process starts. */
  readonly spawnFn?: SpawnFn;
}

export class AntigravityCliAdapter implements HarnessAdapter {
  readonly harnessId = ANTIGRAVITY_CLI_HARNESS_ID;
  readonly adapterVersion = ANTIGRAVITY_CLI_ADAPTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, AntigravityCliSession>();
  private readonly transcript: ProcessBatchTranscriptMapper;

  constructor(private readonly options: AntigravityCliAdapterOptions) {
    this.transcript = new ProcessBatchTranscriptMapper(
      options.emit,
      options.emitV2,
      options.content,
      {
        semanticNamespace: 'antigravity_cli',
        processTitle: 'Antigravity task',
        failureMessage: 'Antigravity could not complete that task.',
        timeoutMessage: 'Antigravity took too long to complete that task.',
      },
    );
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectAntigravityCli)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
      displayName: 'Antigravity CLI',
      tier: 'B' as const,
      adapterVersion: ANTIGRAVITY_CLI_ADAPTER_VERSION,
      capabilities: ANTIGRAVITY_CLI_CAPABILITIES,
      configuration: antigravityCliConfigurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: detection.failure ? 'error' : 'not_installed',
        readinessDetail: detection.failure ?? 'Install Antigravity CLI to use it in Exec.',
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

  async create(request: CreateSessionRequest): Promise<AdapterSessionReady> {
    // A Canvas grant is validated here, before any process; the token lives only in the child environment.
    const canvas = canvasBatchServer(request, ANTIGRAVITY_CLI_HARNESS_ID);
    if (request.modelId) {
      throw new AdapterError('unsupported_capability', 'Antigravity chooses its native configuration for this task.');
    }
    const session: AntigravityCliSession = {
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId: null,
      worktreePath: request.worktreePath,
      modelId: null,
      activeRun: null,
      abort: null,
      eventCounter: 0,
      eventEpoch: newEventEpoch(),
      activeExecTurnId: null,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      closed: false,
      canvas,
      childOwner: null,
    };
    this.sessions.set(session.sessionId, session);
    return { session, capabilities: ANTIGRAVITY_CLI_CAPABILITIES, models: [], commands: [] };
  }

  async resume(_request: ResumeSessionRequest): Promise<AdapterSessionReady> {
    throw new AdapterError(
      'unsupported_capability',
      'Antigravity compatibility mode cannot resume a previous conversation.',
    );
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    if (bound.activeRun || bound.abort) {
      throw new AdapterError('invalid_request', 'Antigravity is still working on the current task.', true);
    }
    const abort = new AbortController();
    const turnId = this.nextEventId(bound, 'turn');
    if (bound.transcriptProtocol === 'v2' && !context?.execTurnId) {
      throw new AdapterError('invalid_request', 'Antigravity needs a durable turn before it can start work.');
    }
    bound.activeExecTurnId = context?.execTurnId ?? null;
    bound.abort = abort;
    let transcriptTurn: ProcessBatchTurn | null;
    try {
      transcriptTurn = bound.transcriptProtocol === 'v2'
        ? await this.transcript.begin(bound, context!.execTurnId, turnId)
        : null;
    } catch (error) {
      bound.abort = null;
      bound.activeExecTurnId = null;
      throw error;
    }
    if (bound.transcriptProtocol === 'v1') {
      this.emit(bound, `${turnId}:started`, { kind: 'turn', nativeTurnId: turnId, status: 'started' });
      this.emit(bound, this.nextEventId(bound, 'phase-working'), { kind: 'phase_changed', phase: 'working' });
    }
    const run = this.runTask(bound, exactText, turnId, abort, transcriptTurn);
    bound.activeRun = run;
    void run.finally(() => {
      if (bound.activeRun === run) {
        bound.activeRun = null;
        bound.abort = null;
        bound.activeExecTurnId = null;
      }
    });
  }

  async invokeCommand(_session: AdapterSession, _command: HarnessCommand, _argumentText?: string): Promise<void> {
    throw new AdapterError('unsupported_capability', 'Antigravity commands are not available in compatibility mode.');
  }

  async respond(_session: AdapterSession, _nativeRequestId: string, _response: Record<string, unknown>): Promise<void> {
    throw new AdapterError('unsupported_capability', 'Antigravity compatibility mode has no native approval response.');
  }

  async interrupt(session: AdapterSession): Promise<void> {
    this.require(session).abort?.abort();
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound) return;
    if (!bound.closed) {
      bound.closed = true;
      bound.abort?.abort();
      await bound.activeRun;
    }
    // Canvas: only the observed child exit releases the session; a failure keeps it for retry.
    await bound.childOwner?.close();
    this.sessions.delete(bound.sessionId);
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectAntigravityCli)({ executablePath: this.options.executablePath });
    const target = antigravityCliConfigurationTargets(detection).find((candidate) => candidate.id === targetId);
    if (!target) throw new AdapterError('invalid_request', 'That Antigravity setting is not available.');
    return target;
  }

  private async runTask(
    session: AntigravityCliSession,
    exactText: string,
    turnId: string,
    abort: AbortController,
    transcriptTurn: ProcessBatchTurn | null,
  ): Promise<void> {
    let result: ProcessResult | undefined;
    const execMcp = session.canvas ?? execMcpFromEnv(process.env, {
      workspacePath: session.worktreePath,
      harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
    });
    const preamble = session.canvas ? canvasBatchInstructions(session.canvas) : browserToolDeveloperInstructions(execMcp);
    const promptText = preamble ? `${preamble}\n\n---\n\n${exactText}` : exactText;
    try {
      const batch: BatchProcessRequest = {
        command: this.options.executablePath ?? 'agy',
        args: [ANTIGRAVITY_CLI_PROMPT_FLAG, promptText],
        cwd: session.worktreePath,
        env: execMcpChildEnvironment(execMcp),
        signal: abort.signal,
        policy: BATCH_POLICY,
        ...(transcriptTurn ? {
          onStdout: transcriptTurn.stdout,
          onStderr: transcriptTurn.stderr,
        } : {}),
      };
      result = session.canvas
        ? await runCanvasBatch(batch, (owner) => { session.childOwner = owner; }, this.options.spawnFn)
        : await (this.options.runBatch ?? runBatchProcess)(batch);
      if (transcriptTurn) await this.transcript.finish(session, transcriptTurn, result);
      else this.finishRun(session, turnId, result);
    } catch {
      const bindingExit = result === undefined ? 'stream_error' : undefined;
      if (transcriptTurn) await this.transcript.fail(session, transcriptTurn, bindingExit).catch(() => undefined);
      else this.failRun(session, turnId, 'Antigravity could not complete that task.', 'native_protocol_error', bindingExit);
    }
  }

  private finishRun(session: AntigravityCliSession, turnId: string, result: ProcessResult): void {
    if (session.closed) return;
    const combinedOutput = `${result.stdout}\n${result.stderr}`.toLowerCase();
    const isMcpDenied =
      combinedOutput.includes('auto-denied') ||
      (combinedOutput.includes('permission') && combinedOutput.includes('denied') && combinedOutput.includes('mcp')) ||
      combinedOutput.includes('pending mcp permission');

    if (isMcpDenied && (result.terminalState === 'failed' || !visibleOutput(result.stdout))) {
      this.failRun(
        session,
        turnId,
        "Antigravity auto-denied MCP tools under its safe permission policy. Run 'agy' interactively to approve MCP permissions for 'exec', or configure permissions in Antigravity settings.",
        'native_protocol_error',
      );
      return;
    }

    if (result.terminalState === 'succeeded') {
      const output = visibleOutput(result.stdout);
      if (output) {
        const itemId = `${turnId}:response`;
        this.emit(session, `${itemId}:delta`, { kind: 'message_delta', itemId, text: output });
        this.emit(session, `${itemId}:completed`, { kind: 'message_completed', itemId, text: output });
      }
      this.emit(session, `${turnId}:completed`, { kind: 'turn', nativeTurnId: turnId, status: 'completed' });
      this.emit(session, this.nextEventId(session, 'phase-idle'), { kind: 'phase_changed', phase: 'idle' });
      return;
    }
    if (result.terminalState === 'cancelled') {
      this.emit(session, `${turnId}:cancelled`, { kind: 'turn', nativeTurnId: turnId, status: 'cancelled' });
      this.emit(session, this.nextEventId(session, 'phase-idle'), { kind: 'phase_changed', phase: 'idle' });
      return;
    }
    this.failRun(
      session,
      turnId,
      result.terminalState === 'timed_out'
        ? 'Antigravity took too long to complete that task.'
        : 'Antigravity could not complete that task.',
      result.terminalState === 'timed_out' ? 'timeout' : 'native_protocol_error',
    );
  }

  private failRun(
    session: AntigravityCliSession,
    turnId: string,
    message: string,
    code: 'timeout' | 'native_protocol_error' = 'native_protocol_error',
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    if (session.closed) return;
    this.emit(session, this.nextEventId(session, 'error'), {
      kind: 'error', failure: { code, message, retryable: true },
    });
    this.emit(session, `${turnId}:failed`, { kind: 'turn', nativeTurnId: turnId, status: 'failed' });
    this.emit(session, this.nextEventId(session, 'phase-failed'), { kind: 'phase_changed', phase: 'failed' }, bindingExit);
  }

  private require(session: AdapterSession): AntigravityCliSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError('unknown_session', 'This conversation is no longer connected to Antigravity.', true);
    }
    return bound;
  }

  private emit(
    session: AntigravityCliSession,
    eventId: string,
    event: HarnessEvent,
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    this.options.emit(session.sessionId, {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(bindingExit ? { bindingExit } : {}),
      event,
    });
  }

  private nextEventId(session: AntigravityCliSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
  }
}

function visibleOutput(output: string): string {
  const normalized = output.replace(ANSI_ESCAPE_SEQUENCE, '').trim();
  return normalized.length <= MAX_VISIBLE_OUTPUT_CHARS
    ? normalized
    : `${normalized.slice(0, MAX_VISIBLE_OUTPUT_CHARS - 1)}…`;
}
