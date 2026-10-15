/**
 * Command Code's documented safe headless integration.
 *
 * This is deliberately a task runner, not a synthetic persistent chat. Each
 * task starts one bounded `cmd --print` invocation in plan mode. The vendor
 * does not provide an interactive event or approval protocol for this path,
 * so Exec records only the visible final response and terminal turn state.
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
  browserToolDeveloperInstructions,
  execMcpChildEnvironment,
  execMcpFromEnv,
  type ExecMcpServer,
} from '../../mcp/execMcpServer.js';
import { COMMAND_CODE_CAPABILITIES } from './capabilities.js';
import {
  COMMAND_CODE_ADAPTER_VERSION,
  COMMAND_CODE_HARNESS_ID,
  COMMAND_CODE_SAFE_ARGS,
} from './protocol.js';
import {
  commandCodeConfigurationTargets,
  detectCommandCode,
  type CommandCodeDetection,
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

interface CommandCodeSession extends AdapterSession {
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

export interface CommandCodeAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  readonly detectFn?: (request: DetectRequest) => Promise<CommandCodeDetection>;
  readonly runBatch?: BatchProcessRunner;
  /** Canvas task children only; tests inject a fake so no process starts. */
  readonly spawnFn?: SpawnFn;
}

export class CommandCodeAdapter implements HarnessAdapter {
  readonly harnessId = COMMAND_CODE_HARNESS_ID;
  readonly adapterVersion = COMMAND_CODE_ADAPTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, CommandCodeSession>();
  /** Worktrees already cleared of the legacy project server entry. */
  private readonly legacyCleaned = new Set<string>();
  private readonly transcript: ProcessBatchTranscriptMapper;

  constructor(private readonly options: CommandCodeAdapterOptions) {
    this.transcript = new ProcessBatchTranscriptMapper(
      options.emit,
      options.emitV2,
      options.content,
      {
        semanticNamespace: 'command_code',
        processTitle: 'Command Code task',
        failureMessage: 'Command Code could not complete that task.',
        timeoutMessage: 'Command Code took too long to complete that task.',
      },
    );
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectCommandCode)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: COMMAND_CODE_HARNESS_ID,
      displayName: 'Command Code',
      tier: 'B' as const,
      adapterVersion: COMMAND_CODE_ADAPTER_VERSION,
      capabilities: COMMAND_CODE_CAPABILITIES,
      configuration: commandCodeConfigurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: detection.failure ? 'error' : 'not_installed',
        readinessDetail: detection.failure ?? 'Install Command Code to use it in Exec.',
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
    const canvas = canvasBatchServer(request, COMMAND_CODE_HARNESS_ID);
    if (request.modelId) {
      throw new AdapterError('unsupported_capability', 'Command Code chooses its native configuration for this task.');
    }
    const session: CommandCodeSession = {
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
    if (!canvas) await this.removeLegacyServer(request.worktreePath);
    return { session, capabilities: COMMAND_CODE_CAPABILITIES, models: [], commands: [] };
  }

  async resume(_request: ResumeSessionRequest): Promise<AdapterSessionReady> {
    throw new AdapterError(
      'unsupported_capability',
      'Command Code compatibility mode cannot resume a previous conversation.',
    );
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    if (bound.activeRun || bound.abort) {
      throw new AdapterError('invalid_request', 'Command Code is still working on the current task.', true);
    }
    const abort = new AbortController();
    const turnId = this.nextEventId(bound, 'turn');
    if (bound.transcriptProtocol === 'v2' && !context?.execTurnId) {
      throw new AdapterError('invalid_request', 'Command Code needs a durable turn before it can start work.');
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
    throw new AdapterError('unsupported_capability', 'Command Code commands are not available in compatibility mode.');
  }

  async respond(_session: AdapterSession, _nativeRequestId: string, _response: Record<string, unknown>): Promise<void> {
    throw new AdapterError('unsupported_capability', 'Command Code compatibility mode has no native approval response.');
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    bound.abort?.abort();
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

  /**
   * Exec's MCP server is registered user-wide by execd. An older Exec wrote an
   * `exec-browser` entry, with its bearer, into the worktree's project
   * configuration; remove it once per worktree. Best effort and bounded.
   */
  private async removeLegacyServer(worktreePath: string): Promise<void> {
    if (!execMcpFromEnv() || this.legacyCleaned.has(worktreePath)) return;
    this.legacyCleaned.add(worktreePath);
    await (this.options.runBatch ?? runBatchProcess)({
      command: this.options.executablePath ?? 'cmd',
      args: ['mcp', 'remove', '-s', 'project', 'exec-browser'],
      cwd: worktreePath,
      signal: AbortSignal.timeout(5_000),
      policy: BATCH_POLICY,
    }).catch(() => undefined);
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectCommandCode)({ executablePath: this.options.executablePath });
    const target = commandCodeConfigurationTargets(detection).find((candidate) => candidate.id === targetId);
    if (!target) throw new AdapterError('invalid_request', 'That Command Code setting is not available.');
    return target;
  }

  private async runTask(
    session: CommandCodeSession,
    exactText: string,
    turnId: string,
    abort: AbortController,
    transcriptTurn: ProcessBatchTurn | null,
  ): Promise<void> {
    let result: ProcessResult | undefined;
    const execMcp = session.canvas ?? execMcpFromEnv(process.env, {
      workspacePath: session.worktreePath,
      harnessId: COMMAND_CODE_HARNESS_ID,
    });
    const preamble = session.canvas ? canvasBatchInstructions(session.canvas) : browserToolDeveloperInstructions(execMcp);
    const promptText = preamble ? `${preamble}\n\n---\n\n${exactText}` : exactText;
    try {
      const batch: BatchProcessRequest = {
        command: this.options.executablePath ?? 'cmd',
        args: [...COMMAND_CODE_SAFE_ARGS, promptText],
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
      else this.failRun(session, turnId, 'Command Code could not complete that task.', 'native_protocol_error', bindingExit);
    }
  }

  private finishRun(session: CommandCodeSession, turnId: string, result: ProcessResult): void {
    if (session.closed) return;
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
    const message = result.terminalState === 'timed_out'
      ? 'Command Code took too long to complete that task.'
      : 'Command Code could not complete that task.';
    this.failRun(session, turnId, message, result.terminalState === 'timed_out' ? 'timeout' : 'native_protocol_error');
  }

  private failRun(
    session: CommandCodeSession,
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

  private require(session: AdapterSession): CommandCodeSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError('unknown_session', 'This Command Code conversation is no longer connected.', true);
    }
    return bound;
  }

  private emit(
    session: CommandCodeSession,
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

  private nextEventId(session: CommandCodeSession, prefix: string): string {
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
