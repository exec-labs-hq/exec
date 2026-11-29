import { isKnownApplicationCommand } from '../contracts/command-map.js';
import type {
  HostBrowseResult,
  SshConfigHostEntry,
  SshHostProbeResult,
  SshHostsSnapshot,
  SshHostSummary,
} from '../../ui/platform/tauri/hosts.js';
import type { CommandHandler, PlaywrightTauriHost } from './tauri-host.js';

const REMOTE_ID_RE = /^(ssh_[0-9a-f]{16})(?:__|~|::)(.+)$/;
const REMOTE_PATH_RE = /^\/__exec_ssh__\/(ssh_[0-9a-f]{16})(\/.*)?$/;
const DEFAULT_FP = 'SHA256:4bV8n2xKp9mQ7rT1wL5zF3cY6vB0dH8sJ2gA4eU9iO0';

function qualifyOut(hostId: string, value: unknown, parentKey?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => qualifyOut(hostId, item, parentKey));
  if (!value || typeof value !== 'object') return value;
  const src = value as Record<string, unknown>;
  const skipId = parentKey === 'models' || parentKey === 'efforts' || parentKey === 'commands'
    || parentKey === 'configuration' || ('harnessId' in src && 'tier' in src);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'string' && v.length > 0) {
      if ((k === 'path' || k === 'cwd' || k === 'worktreePath' || k === 'repositoriesRoot' || k === 'parentPath' || k === 'homePath') && v.startsWith('/')) {
        out[k] = REMOTE_PATH_RE.test(v) ? v : `/__exec_ssh__/${hostId}${v}`;
      } else if ((k === 'id' && !skipId) || ((k.endsWith('Id') || k.endsWith('_id')) && !['harnessId', 'modelId', 'agentId', 'clientId', 'organizationId', 'userId', 'runnerInstanceId', 'enrollmentId'].includes(k))) {
        out[k] = REMOTE_ID_RE.test(v) ? v : `${hostId}__${v}`;
      } else {
        out[k] = v;
      }
    } else {
      out[k] = qualifyOut(hostId, v, k);
    }
  }
  return out;
}

function stripIn(hostId: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripIn(hostId, item));
  if (typeof value === 'string') {
    const pm = REMOTE_PATH_RE.exec(value);
    if (pm?.[1] === hostId) return pm[2] || '/';
    const im = REMOTE_ID_RE.exec(value);
    if (im?.[1] === hostId) return im[2];
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stripIn(hostId, v);
  return out;
}

export function registerSshHostHandlers(host: PlaywrightTauriHost): void {
  const hosts = new Map<string, SshHostSummary>();
  const loopGrants = new Map<string, Array<Record<string, unknown>>>();
  let revision = 0;
  let seq = 0;

  const registerIfKnown = (command: string, handler: CommandHandler): void => {
    if (isKnownApplicationCommand(command)) host.registerHandler(command, handler);
  };

  const snapshot = (): SshHostsSnapshot => structuredClone({ revision, hosts: [...hosts.values()] });
  const emitChanged = async (hostId?: string): Promise<void> => {
    await host.emit('exec://ssh-hosts-changed', { revision, ...(hostId ? { hostId } : {}) });
  };

  const configEntries: SshConfigHostEntry[] = [
    { alias: 'dev-ubuntu', hostname: '127.0.0.1', username: 'ubuntu', port: 2222, identityFile: '~/.ssh/id_ed25519' },
  ];

  registerIfKnown('ssh_hosts_list', async () => snapshot());
  registerIfKnown('ssh_hosts_config_list', async () => structuredClone({ entries: configEntries }));

  registerIfKnown('ssh_hosts_probe', async (args): Promise<SshHostProbeResult> => {
    const hostname = String(args.hostname ?? '').trim();
    const username = String(args.username ?? 'ubuntu').trim();
    const port = Number(args.port ?? 22);
    if (!hostname || hostname.startsWith('-') || username.startsWith('-')) {
      throw Object.assign(new Error('Enter a valid SSH host and username.'), { code: 'invalid_ssh_endpoint', retryable: false });
    }
    const prior = [...hosts.values()].find((h) => h.hostname === hostname && h.port === port && h.username === username);
    return {
      hostname,
      resolvedHostname: hostname,
      port,
      username,
      fingerprint: DEFAULT_FP,
      algorithm: 'ssh-ed25519',
      knownHostStatus: prior?.fingerprint ? (prior.fingerprint === DEFAULT_FP ? 'known' : 'changed') : 'unknown',
      previousFingerprint: prior?.fingerprint && prior.fingerprint !== DEFAULT_FP ? prior.fingerprint : null,
    };
  });

  registerIfKnown('ssh_hosts_connect', async (args): Promise<SshHostsSnapshot> => {
    const hostname = String(args.hostname ?? '').trim();
    const username = String(args.username ?? 'ubuntu').trim();
    const port = Number(args.port ?? 22);
    const expectedFp = String(args.expected_fingerprint ?? DEFAULT_FP).trim();
    if (!hostname || hostname.startsWith('-') || username.startsWith('-')) {
      throw Object.assign(new Error('Enter a valid SSH host and username.'), { code: 'invalid_ssh_endpoint', retryable: false });
    }
    let existingId = typeof args.host_id === 'string' ? args.host_id : undefined;
    if (args.replace_confirmed === true) {
      const oldHost = existingId ? hosts.get(existingId) : undefined;
      if (!oldHost || oldHost.state !== 'runner_identity_changed'
        || oldHost.hostname !== hostname || oldHost.port !== port || oldHost.username !== username) {
        throw Object.assign(new Error('Verify a different runner before replacement.'), { code: 'ssh_replacement_unavailable', retryable: false });
      }
      hosts.delete(oldHost.id);
      existingId = undefined;
    }
    if (!existingId && [...hosts.values()].some((h) => h.hostname === hostname && h.port === port && h.username === username)) {
      throw Object.assign(new Error('This SSH host is already saved for your account.'), { code: 'duplicate_ssh_host', retryable: false });
    }
    const id = existingId ?? `ssh_${String(++seq).padStart(16, '0')}`;
    const record: SshHostSummary = {
      id,
      label: String(args.label ?? hostname).trim() || hostname,
      hostname,
      username,
      port,
      authMethod: (args.auth_method as SshHostSummary['authMethod']) ?? 'agent',
      identityFile: typeof args.identity_file === 'string' ? args.identity_file : null,
      sshConfigAlias: typeof args.ssh_config_alias === 'string' ? args.ssh_config_alias : null,
      fingerprint: expectedFp,
      fingerprintAlgorithm: 'ssh-ed25519',
      runnerInstanceId: `runinst_${seq}`,
      runnerVersion: '0.1.0',
      enrollmentId: `enr_${seq}`,
      defaultProjectsDir: `/home/${username}/exec`,
      state: 'connected',
      statusMessage: null,
      lastConnectedAtMs: host.state.nowMs,
      capabilities: {
        sandboxAvailable: true,
        sandboxProfile: 'exec-ubuntu-24.04-v1',
        computerUseOptIn: false,
        computerUseReady: false,
        browserReady: true,
        studioReady: true,
        mediaReady: true,
      },
    };
    hosts.set(id, record);
    revision += 1;
    await emitChanged(id);
    return snapshot();
  });

  registerIfKnown('ssh_hosts_update', async (args): Promise<SshHostsSnapshot> => {
    const id = String(args.host_id ?? '');
    const found = hosts.get(id);
    if (!found) throw Object.assign(new Error('SSH host not found.'), { code: 'host_not_found', retryable: false });
    if (typeof args.label === 'string' && args.label.trim()) found.label = args.label.trim();
    if (typeof args.computer_use_opt_in === 'boolean' && found.capabilities) {
      if (found.state === 'connected') {
        found.capabilities.computerUseOptIn = args.computer_use_opt_in;
        found.capabilities.computerUseConsentConfirmed = true;
        found.pendingConsentRevoke = false;
      } else if (!args.computer_use_opt_in) {
        found.pendingConsentRevoke = true;
      } else {
        throw Object.assign(new Error('Reconnect before allowing access.'), { code: 'computer_consent_requires_connection', retryable: true });
      }
    }
    revision += 1;
    await emitChanged(id);
    return snapshot();
  });

  registerIfKnown('ssh_hosts_disconnect', async (args): Promise<SshHostsSnapshot> => {
    const id = String(args.host_id ?? '');
    const found = hosts.get(id);
    if (!found) throw Object.assign(new Error('SSH host not found.'), { code: 'host_not_found', retryable: false });
    found.state = 'disconnected';
    revision += 1;
    await emitChanged(id);
    return snapshot();
  });

  registerIfKnown('ssh_hosts_remove', async (args): Promise<SshHostsSnapshot> => {
    const id = String(args.host_id ?? '');
    const found = hosts.get(id);
    if (!found) throw Object.assign(new Error('SSH host not found.'), { code: 'host_not_found', retryable: false });
    if (args.revoke_remote === false && (args.forget_locally !== true || found.state === 'connected')) {
      throw Object.assign(new Error('Confirm forgetting this offline host.'), { code: 'confirm_local_forget', retryable: false });
    }
    hosts.delete(id);
    revision += 1;
    await emitChanged(id);
    return snapshot();
  });

  const buildBrowse = (baseHome: string, rawPath?: unknown, hostId?: string): HostBrowseResult => {
    const clean = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim().replace(/\/+$/, '') || '/' : baseHome;
    const wrap = (p: string) => (hostId ? `/__exec_ssh__/${hostId}${p}` : p);
    const parent = clean === '/' ? null : wrap(clean.slice(0, clean.lastIndexOf('/')) || '/');
    return {
      path: wrap(clean),
      parentPath: parent,
      homePath: wrap(baseHome),
      entries: [
        { name: 'exec', path: wrap(`${clean === '/' ? '' : clean}/exec`), isDir: true, isGitRepo: false },
        { name: 'sample-repo', path: wrap(`${clean === '/' ? '' : clean}/sample-repo`), isDir: true, isGitRepo: true },
      ],
    };
  };

  registerIfKnown('browse_host_dir', async (args) => buildBrowse('/workspace', args.path));
  registerIfKnown('ssh_hosts_browse_dir', async (args) => {
    const hostId = String(args.host_id ?? '');
    const found = hosts.get(hostId);
    if (!found || found.state !== 'connected') {
      throw Object.assign(new Error('SSH host is offline.'), { code: 'host_disconnected', retryable: true });
    }
    return buildBrowse(`/home/${found.username}`, args.path, hostId);
  });

  registerIfKnown('ssh_host_invoke', async (args, webviewLabel) => {
    const hostId = String(args.host_id ?? '');
    const found = hosts.get(hostId);
    if (!found || found.state !== 'connected') {
      throw Object.assign(new Error('SSH host is offline.'), { code: 'host_disconnected', retryable: true });
    }
    const operation = String(args.operation ?? '');
    const stripped = (stripIn(hostId, args.payload ?? {}) ?? {}) as Record<string, unknown>;
    if (operation === 'get_repository_defaults') {
      return { repositoriesRoot: `/__exec_ssh__/${hostId}/home/${found.username}/exec` };
    }
    const raw = await host.invoke(webviewLabel, operation, stripped);
    return qualifyOut(hostId, raw);
  });

  registerIfKnown('loop_mcp_grant_list', async (args) => loopGrants.get(String(args.loop_id ?? '')) ?? []);
  registerIfKnown('loop_mcp_grant_upsert', async (args) => {
    const loopId = String(args.loop_id ?? '');
    const serverId = String(args.server_id ?? '');
    const list = loopGrants.get(loopId) ?? [];
    const existingIdx = list.findIndex((g) => g.serverId === serverId);
    const entry = {
      id: typeof args.id === 'string' ? args.id : `lmg_${list.length + 1}`,
      loopId,
      serverId,
      transport: String(args.transport ?? 'http'),
      endpointOrCommand: String(args.endpoint_or_command ?? ''),
      args: Array.isArray(args.args) ? args.args : [],
      allowedEffects: Array.isArray(args.allowed_effects) ? args.allowed_effects : [],
      secretRef: args.secret_ref ?? null,
      grantedAtMs: host.state.nowMs,
      revokedAtMs: null,
      version: existingIdx >= 0 ? Number(list[existingIdx]!.version ?? 1) + 1 : 1,
    };
    if (existingIdx >= 0) list[existingIdx] = entry;
    else list.push(entry);
    loopGrants.set(loopId, list);
    return entry;
  });
  registerIfKnown('loop_mcp_grant_revoke', async (args) => {
    const loopId = String(args.loop_id ?? '');
    const serverId = String(args.server_id ?? '');
    const list = loopGrants.get(loopId) ?? [];
    const found = list.find((g) => g.serverId === serverId);
    if (found) found.revokedAtMs = host.state.nowMs;
    return { revoked: Boolean(found), grant: found ?? null };
  });
  registerIfKnown('remote_tool_state', async () => ({
    headlessToolsActive: true,
    sandboxAvailable: true,
    computerUseReady: false,
    browser: { tabs: [] },
    artifacts: { items: [] },
    studio: { documents: [] },
    computer: { active: false },
  }));
  registerIfKnown('remote_tool_action', async () => ({ ok: true }));
}
