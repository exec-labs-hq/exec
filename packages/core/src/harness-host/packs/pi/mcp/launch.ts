/** Own Pi and its MCP child as one resource until both physically exit. */
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { AdapterError, AdapterStartupCleanupError, type CreateSessionRequest } from '../../../adapter.js';
import { execMcpForSession } from '../../../mcp/execMcpForSession.js';
import { browserToolDeveloperInstructions, type ExecMcpServer } from '../../../mcp/execMcpServer.js';
import { ChildProcessChannel, type SpawnFn } from '../../../transport/childProcessChannel.js';
import { sessionEnvironmentForChild } from '../../../transport/sessionEnvironment.js';
import { PiMcpClient, type PiMcpClientOptions } from './client.js';
import { PiMcpRelay } from './relay.js';
import { piToolPolicyArgs } from './toolPolicy.js';
import { piMcpStartupError } from './startupError.js';
import type { JsonRpcChannel } from '../../../transport/jsonRpc.js';

export interface PiMcpLaunchOptions {
  readonly request: CreateSessionRequest;
  readonly server: ExecMcpServer;
  readonly resumeSessionFile: string | null;
  readonly executablePath?: string;
  readonly spawnFn?: SpawnFn;
  readonly clientFactory?: (options: PiMcpClientOptions) => PiMcpClient;
  readonly onScopedFailure?: () => void;
  readonly scopedStopGraceMs?: number;
}

export class PiMcpLaunch {
  private readonly client: PiMcpClient;
  private channel?: ChildProcessChannel;
  private relay?: PiMcpRelay;
  private closeAttempt?: Promise<void>;
  private backstopTimer?: ReturnType<typeof setTimeout>;
  private toolsAttached = false;
  private ready = false;
  private closing = false;
  private scopedFailed = false;
  private unavailableNotified = false;
  unavailable = false;

  constructor(private readonly options: PiMcpLaunchOptions) {
    this.client = (options.clientFactory ?? ((config) => new PiMcpClient(config)))({
      cwd: options.request.worktreePath,
      onToolsChanged: () => this.checkLiveReadiness(),
      onDisconnected: () => this.checkLiveReadiness(),
    });
  }

  get scoped(): boolean { return Boolean(this.options.server.canvasOnly || this.options.server.token); }
  takeUnavailableNotice(): boolean {
    if (!this.unavailable || this.unavailableNotified) return false;
    return (this.unavailableNotified = true);
  }

  async start(): Promise<ChildProcessChannel> {
    const { request, server } = this.options;
    let extensionPath: string | undefined;
    try {
      extensionPath = piMcpExtensionPath();
      await this.client.connect(server);
      this.assertRequiredTools();
      this.toolsAttached = true;
    } catch (error) {
      if (this.scoped) throw piMcpStartupError(error);
      await this.client.close();
      this.unavailable = true;
    }
    const spawnFn: SpawnFn = (command, args, options) => {
      const child = (this.options.spawnFn ?? spawn)(command, args, {
        ...options,
        ...(this.toolsAttached ? { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] as const } : {}),
      });
      if (this.toolsAttached) {
        const pipe = child.stdio[3] as Duplex | null;
        if (pipe) this.relay = new PiMcpRelay(pipe, {
          client: this.client,
          worktreePath: request.worktreePath,
          scoped: this.scoped,
          resumeSessionFile: this.options.resumeSessionFile,
          instructions: browserToolDeveloperInstructions(server),
          onFailure: () => this.failScoped(),
        });
      }
      return child;
    };
    this.channel = new ChildProcessChannel({
      command: this.options.executablePath ?? 'pi',
      args: [
        '--mode', 'rpc',
        ...piToolPolicyArgs(request.filePolicy, this.client.listTools()),
        ...(this.toolsAttached && extensionPath ? ['--extension', extensionPath] : []),
      ],
      cwd: request.worktreePath,
      env: this.toolsAttached
        ? { ...sessionEnvironmentForChild(request.planningEnvironment), EXEC_PI_MCP_FD: '3' }
        : sessionEnvironmentForChild(request.planningEnvironment),
      logTag: 'pi', spawnFn, exitRequired: true,
    });
    return this.channel;
  }

  async waitReady(initial = false): Promise<void> {
    if (this.toolsAttached) {
      if (!this.relay) throw new Error('Pi did not attach the Exec tools.');
      try {
        await this.relay.waitReady(8_000, initial);
        this.assertRequiredTools();
        if (!initial || this.options.resumeSessionFile === null) this.ready = true;
      } catch (error) {
        if (this.scoped) throw piMcpStartupError(error);
        // Registration failed before any prompt. Leave the original Pi alive,
        // deactivate the extension through pipe EOF, and retain ordinary chat.
        this.relay.close();
        await this.client.close();
        this.toolsAttached = false;
        this.unavailable = true;
      }
    }
  }

  assertDispatchReady(): void {
    this.assertRequiredTools();
    if (this.scoped) {
      if (this.scopedFailed || !this.relay) throw new AdapterError('unsupported_capability', 'Pi tools are unavailable.', true);
      this.relay.assertReady();
    }
  }

  noteExtensionError(extensionPath: unknown): void {
    if (this.scoped && typeof extensionPath === 'string' && isExecPiMcpExtensionPath(extensionPath)) this.failScoped();
  }

  armBackstop(onExpire: () => void): void {
    this.clearBackstop();
    this.backstopTimer = setTimeout(() => {
      this.backstopTimer = undefined;
      if (!this.closing) onExpire();
    }, this.options.scopedStopGraceMs ?? 500);
    this.backstopTimer.unref?.();
  }

  clearBackstop(): void { clearTimeout(this.backstopTimer); this.backstopTimer = undefined; }

  private checkLiveReadiness(): void {
    if (!this.scoped || !this.ready || this.closing || this.scopedFailed) return;
    try { this.assertRequiredTools(); } catch { this.failScoped(); }
  }

  private failScoped(): void {
    if (!this.scoped || !this.ready || this.closing || this.scopedFailed) return;
    this.scopedFailed = true;
    this.relay?.close();
    this.options.onScopedFailure?.();
  }

  /** Revalidate live availability before dispatch; never replay an accepted prompt. */
  assertRequiredTools(): void {
    const { server } = this.options;
    const names = new Set(this.client.listTools().map((tool) => tool.name));
    const hasLoopTools = names.has('loop_status') && names.has('loop_report');
    const hasSwarmTools = names.has('orchestration_status') && names.has('orchestration_send');
    if ((server.token && !server.canvasOnly && !hasLoopTools && !hasSwarmTools) || (server.canvasOnly &&
      (!names.has('canvas_list') || !names.has('canvas_screenshot') ||
       [...names].some((name) => !/^(canvas|video)_/.test(name))))) {
      throw new AdapterError('unsupported_capability', 'Exec tools are unavailable for this Pi conversation.', true);
    }
  }

  close(): Promise<void> {
    this.closing = true;
    this.clearBackstop();
    if (this.closeAttempt) return this.closeAttempt;
    this.relay?.close();
    // Always attempt both children, even when one cannot confirm its exit.
    const attempt = Promise.allSettled([this.channel?.close(), this.client.close()]).then((results) => {
      if (results.some((result) => result.status === 'rejected')) throw new AdapterError(
        'native_protocol_error', 'Exec could not finish closing this Pi conversation.', true,
      );
    }).finally(() => { if (this.closeAttempt === attempt) this.closeAttempt = undefined; });
    this.closeAttempt = attempt;
    return attempt;
  }
}

function canonicalPath(path: string): string {
  try { return realpathSync.native(path); } catch { return resolve(path); }
}

const EXTENSION_CANDIDATES = ['./packs/pi/mcp/extension.js', './extension.js', './extension.ts'].map(
  (rel) => fileURLToPath(new URL(rel, import.meta.url)),
);

const KNOWN_EXTENSION_PATHS = [
  ...EXTENSION_CANDIDATES,
  ...(import.meta.url.endsWith('.ts')
    ? [fileURLToPath(new URL('../../../../../dist/harness-host/packs/pi/mcp/extension.js', import.meta.url))]
    : []),
];

export function isExecPiMcpExtensionPath(candidate: string): boolean {
  const normalized = canonicalPath(candidate);
  return KNOWN_EXTENSION_PATHS.some((entry) => normalized === canonicalPath(entry));
}

/** Bundled production host and source-mode development resolve the Pi extension deterministically. */
export function piMcpExtensionPath(): string {
  const found = EXTENSION_CANDIDATES.find((entry) => existsSync(entry));
  if (found) return found;
  throw new AdapterError('unsupported_capability', 'Pi tools are unavailable. Restart Exec and try again.');
}

/** Preserve the existing launch when no first-party server is configured. */
export async function openPiChannel(
  options: Omit<PiMcpLaunchOptions, 'server'> & { channelFactory?: (request: CreateSessionRequest) => JsonRpcChannel },
  owners: Map<string, PiMcpLaunch>,
): Promise<JsonRpcChannel> {
  const { request } = options;
  const server = execMcpForSession(request, 'pi');
  if (request.sessionMode !== 'tool_free_output' && request.mcpToken !== undefined &&
      (!server || server.token !== request.mcpToken)) {
    throw new AdapterError('invalid_request', 'Exec tool access is invalid.');
  }
  if (options.channelFactory) {
    if (server?.canvasOnly || server?.token) throw new AdapterError('unsupported_capability', 'Pi tools are unavailable.');
    return options.channelFactory(request);
  }
  if (server) {
    const owner = new PiMcpLaunch({ ...options, server });
    owners.set(request.sessionId, owner);
    try { return await owner.start(); } catch (error) {
      const cleanup = owner.close();
      try { await cleanup; owners.delete(request.sessionId); } catch {
        throw new AdapterStartupCleanupError('Exec could not finish closing this Pi conversation.', {
          sessionId: request.sessionId, bindingGeneration: request.bindingGeneration,
          worktreePath: request.worktreePath, nativeSessionId: null, modelId: request.modelId ?? null,
        }, cleanup);
      }
      if (error instanceof AdapterError) throw error;
      throw new AdapterError('native_protocol_error', 'Exec could not start the Pi tools.', true);
    }
  }
  const readOnlyTools = piToolPolicyArgs(request.filePolicy);
  return new ChildProcessChannel({
    command: options.executablePath ?? 'pi',
    args: request.sessionMode === 'tool_free_output' ? [
      '--mode', 'rpc', '--no-tools', '--no-extensions', '--no-skills',
      '--no-prompt-templates', '--no-context-files', '--no-approve', '--no-session',
      '--system-prompt', 'You are a tool-free assistant. Return only the requested answer.',
      '--append-system-prompt', '',
    ] : ['--mode', 'rpc', ...readOnlyTools],
    cwd: request.worktreePath,
    env: sessionEnvironmentForChild(request.planningEnvironment),
    logTag: 'pi', spawnFn: options.spawnFn,
  });
}
