import { AdapterError, AdapterStartupCleanupError, type AdapterSession, type AdapterSessionReady,
  type CreateSessionRequest, type DetectRequest, type HarnessAdapter, type ResumeSessionRequest,
  type TurnDispatchContext } from '../../adapter.js';
import type { HarnessCommand, HarnessInventoryItem } from '../../protocol.js';
import type { AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import { AcpHistoryCleanupError } from '../acp/canvasClosure.js';
import { OpenCodeAdapter as LegacyAdapter, type OpenCodeAdapterOptions } from './adapter.js';
import { OPENCODE_CAPABILITIES } from './capabilities.js';
import { detectOpenCode, openCodeConfigurationTargets, type OpenCodeDetection } from './settings.js';
import { OpenCodeV2Adapter, OPENCODE_V2_CAPABILITIES } from './v2Adapter.js';

export const OPENCODE_ROUTER_VERSION = 'opencode-versioned-v2';
const UNSUPPORTED_VERSION = 'Exec supports OpenCode 1 and OpenCode 2.3 or later in the 2.x series.';
export interface VersionedOpenCodeOptions extends OpenCodeAdapterOptions {
  readonly acpConnectionFactory?: AcpPackAdapterOptions<OpenCodeDetection>['connectionFactory'];
}
type Version = 'v1' | 'v2';
function supportedVersion(version: string | undefined): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  if (match?.[1] === '1') return 'v1';
  if (match?.[1] === '2' && Number(match[2]) >= 3) return 'v2';
  return null;
}

/** The installed version selects one protocol; each session retains that exact owner. */
export class OpenCodeAdapter implements HarnessAdapter {
  readonly harnessId = 'opencode';
  readonly adapterVersion = OPENCODE_ROUTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;
  readonly supportsToolFreeOutput = true as const;
  private readonly legacy: LegacyAdapter;
  private readonly v2: OpenCodeV2Adapter;
  private readonly toolFree: OpenCodeV2Adapter;
  private readonly owners = new Map<AdapterSession, HarnessAdapter>();
  private readonly opening = new Set<string>();

  constructor(private readonly options: VersionedOpenCodeOptions) {
    this.legacy = new LegacyAdapter(options);
    const acpOptions = { ...options, connectionFactory: options.acpConnectionFactory };
    this.v2 = new OpenCodeV2Adapter(acpOptions);
    this.toolFree = new OpenCodeV2Adapter(acpOptions, true);
  }
  private get legacyInjected(): boolean {
    // Explicit legacy transport injection remains bound to the legacy implementation.
    return !this.options.acpConnectionFactory && Boolean(this.options.connectionFactory || this.options.spawnFn);
  }
  private detection(request: DetectRequest = {}): Promise<OpenCodeDetection> {
    return (this.options.detectFn ?? detectOpenCode)({ executablePath: request.executablePath ?? this.options.executablePath });
  }
  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    if (this.legacyInjected) return this.legacy.detect(request);
    const detection = await this.detection(request);
    const version = supportedVersion(detection.version);
    return {
      harnessId: this.harnessId, displayName: 'OpenCode', tier: 'A', adapterVersion: this.adapterVersion,
      capabilities: version === 'v2' ? OPENCODE_V2_CAPABILITIES : OPENCODE_CAPABILITIES,
      configuration: openCodeConfigurationTargets(detection), detected: detection.installed, models: [],
      ...(detection.version ? { version: detection.version } : {}),
      readiness: !detection.installed ? detection.failure ? 'error' : 'not_installed' : version ? 'ready' : 'incompatible',
      ...(!detection.installed ? { readinessDetail: detection.failure ?? 'Install OpenCode to use it in Exec.' }
        : !version ? { readinessDetail: UNSUPPORTED_VERSION } : {}),
    };
  }
  create(request: CreateSessionRequest): Promise<AdapterSessionReady> { return this.open(request); }
  resume(request: ResumeSessionRequest): Promise<AdapterSessionReady> { return this.open(request); }
  private async open(request: CreateSessionRequest | ResumeSessionRequest): Promise<AdapterSessionReady> {
    if (request.filePolicy === 'read_only') {
      throw new AdapterError('unsupported_capability', 'OpenCode cannot enforce read-only access. Choose another agent.');
    }
    if (this.opening.has(request.sessionId) || [...this.owners.keys()].some(session => session.sessionId === request.sessionId)) {
      throw new AdapterError('invalid_request', 'This OpenCode conversation is already connecting or connected.', true);
    }
    this.opening.add(request.sessionId);
    let owner: HarnessAdapter | undefined;
    try {
      const detection = this.legacyInjected ? undefined : await this.detection();
      if (detection && !detection.installed) throw new AdapterError('not_installed', 'Install OpenCode to use it in Exec.');
      const version = this.legacyInjected ? 'v1' : supportedVersion(detection?.version);
      if (!version) throw new AdapterError('incompatible_version', UNSUPPORTED_VERSION);
      owner = version === 'v1' ? this.legacy : request.sessionMode === 'tool_free_output' ? this.toolFree : this.v2;
      const ready = 'nativeSessionId' in request ? await owner.resume(request) : await owner.create(request);
      this.owners.set(ready.session, owner);
      return ready;
    } catch (error) {
      if (owner && error instanceof AdapterStartupCleanupError) this.owners.set(error.cleanupSession, owner);
      throw error;
    } finally { this.opening.delete(request.sessionId); }
  }
  private owner(session: AdapterSession): HarnessAdapter {
    const owner = this.owners.get(session);
    if (!owner) throw new AdapterError('unknown_session', 'This OpenCode conversation is no longer connected.', true);
    return owner;
  }
  bound(session: AdapterSession): void { this.owner(session).bound?.(session); }
  send(session: AdapterSession, text: string, context?: TurnDispatchContext): Promise<void> {
    return this.owner(session).send(session, text, context);
  }
  invokeCommand(session: AdapterSession, command: HarnessCommand, text?: string, context?: TurnDispatchContext): Promise<void> {
    return this.owner(session).invokeCommand(session, command, text, context);
  }
  respond(session: AdapterSession, id: string, response: Record<string, unknown>): Promise<void> {
    return this.owner(session).respond(session, id, response);
  }
  interrupt(session: AdapterSession): Promise<void> { return this.owner(session).interrupt(session); }
  async reconcile(session: AdapterSession, turnId: string, reason: 'host_restart' | 'missing_output' | 'pressure', nativeTurnId?: string): Promise<void> {
    const owner = this.owner(session);
    if (!owner.reconcile) throw new AdapterError('unsupported_capability', 'OpenCode cannot recover missing output in this conversation.');
    await owner.reconcile(session, turnId, reason, nativeTurnId);
  }
  async close(session: AdapterSession): Promise<void> {
    const owner = this.owners.get(session);
    if (!owner) return;
    try {
      await owner.close(session);
      this.owners.delete(session);
    } catch (error) {
      if (error instanceof AcpHistoryCleanupError) this.owners.delete(session);
      throw error;
    }
  }
  probeConfiguration(id: string) { return this.legacy.probeConfiguration(id); }
}
