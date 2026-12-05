import { BACKUP_INTERVAL_OPTIONS, type BackupPreferences } from '../../ui/entities/workspace/model/storage.js';
import type { ServiceError } from '../../ui/platform/tauri/operations.js';
import { stopPreview, stopScope } from './orchestration-stop.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

export function registerOrchestrationAndSettingsHandlers(host: PlaywrightTauriHost): void {
  const { orchestration, usage, workspace } = host.state;

  const READ_ONLY_HARNESSES: Readonly<Record<string, true>> = {
    codex: true, claude_code: true, pi: true, copilot: true, kimi_code: true, antigravity_cli: true, muse_code: true, omp: true,
  };
  const defaultCandidates = () => [{ position: 0, interfaceMode: 'managed' as const, harnessId: 'codex', modelId: 'gpt-5.2-codex', modelEffort: 'high' }];
  const makeBuiltin = (
    slug: string,
    name: string,
    summary: string,
    instructions: string,
    mutationCapability: 'read_only' | 'mutating',
    plannerCapability = false,
  ) => ({
    id: `builtin_${slug}`,
    builtIn: true,
    slug,
    name,
    summary,
    instructions,
    mutationCapability,
    plannerCapability,
    canDelegate: plannerCapability,
    skillId: null,
    candidates: defaultCandidates(),
  });
  const defaultBuiltins = [
    makeBuiltin('planner', 'Planner', 'Turns a request into clear, practical steps for approval.', 'Create one Draft Plan with clear steps, deliverables, and checks.', 'mutating', true),
    makeBuiltin('implementer', 'Builder', 'Creates or updates the requested files, documents, or software.', 'Produce the requested result using the available tools and materials.', 'mutating'),
    makeBuiltin('reviewer', 'Reviewer', 'Checks work for accuracy, quality, risks, and missing details.', 'Review the supplied result against the request and report actionable findings.', 'read_only'),
    makeBuiltin('investigator', 'Researcher', 'Finds relevant information and answers focused questions with evidence.', 'Investigate one focused question without modifying files.', 'read_only'),
    makeBuiltin('writer', 'Writer', 'Drafts and improves clear content for the intended audience.', 'Create or revise the requested written material.', 'mutating'),
    makeBuiltin('analyst', 'Analyst', 'Compares information, explains patterns, and supports decisions.', 'Examine the supplied information and return a supported recommendation.', 'read_only'),
    makeBuiltin('designer', 'Designer', 'Shapes usable layouts, visuals, and experiences around a clear goal.', 'Turn the request into a usable visual or interaction design.', 'mutating'),
    makeBuiltin('verifier', 'Verifier', 'Checks that a result meets the requirements and works as intended.', 'Verify the result against explicit requirements and report evidence.', 'mutating'),
  ];
  const builtinRouteOverrides = new Map<string, Array<Record<string, unknown>>>();
  const customRoles: Array<Record<string, any>> = [];
  const customSkills = [
    {
      id: 'skill-1',
      name: 'API Contract Check',
      slug: 'api-contract-check',
      body: '# API Contract Check\n\nVerify wire DTO schemas before merging.\n',
      createdAt: '2026-10-16T00:00:00Z',
      updatedAt: '2026-10-16T00:00:00Z',
    },
  ];
  const discoveredSkills = [
    {
      name: 'exec-reviewer-guide',
      label: 'Exec Reviewer Guide',
      description: 'Review the current worktree changes and record a report.',
      sources: ['.agents/skills/exec-reviewer-guide/SKILL.md'],
      scope: 'builtin' as const,
    },
  ];
  const skillInstallations = [
    {
      destination: '~/.codex/skills',
      skillName: 'exec-reviewer-guide',
      state: 'installed' as const,
      conflictDetail: null,
      observedAtMs: host.state.nowMs,
    },
  ];

  host.registerHandler('orchestration_get_thread', async (args) => {
    const threadId = String(args.thread_id ?? 'wt-main');
    return threadId === orchestration.threadRun.threadId ? orchestration.threadRun : null;
  });
  host.registerHandler('orchestration_list_active', async () => [orchestration.threadRun]);
  host.registerHandler('run_list_workers', async () => ({
    workers: orchestration.threadRun.workers.map((w, idx) => ({
      workerId: w.id,
      execTaskId: null,
      roleName: w.roleName,
      title: w.title,
      liveness: w.liveness,
      generation: w.generation,
      holdsWriteLease: w.holdsWriteLease,
      queuedForMs: null,
      updatedAtMs: w.lastEventAtMs,
      cursor: `${idx + 1}:${w.id}`,
    })),
    cursor: `1:${orchestration.threadRun.workers[0]?.id ?? 'worker-1'}`,
    hasMore: false,
  }));
  host.registerHandler('run_acknowledge', async () => true);
  host.registerHandler('run_resume_wakes', async () => {
    (orchestration.threadRun as any).wakesPausedAtMs = null;
    await host.emit('exec://orchestration-changed', { threadId: orchestration.threadRun.threadId });
    return true;
  });

  host.registerHandler('orchestration_stop_preview', async (args) => stopPreview(orchestration, args.worker_id));
  host.registerHandler('orchestration_stop_worker', async (args) => {
    const worker = orchestration.threadRun.workers.find((w) => w.id === args.worker_id);
    if (worker) (worker as any).liveness = 'stopped';
    await host.emit('exec://orchestration-changed', { threadId: orchestration.threadRun.threadId });
  });
  host.registerHandler('orchestration_stop_scope', async (args) => {
    const started = stopScope(orchestration, args);
    await host.emit('exec://orchestration-changed', { threadId: orchestration.threadRun.threadId });
    return started;
  });

  host.registerHandler('orchestration_retry_worker', async () => ({ retried: true }));

  // A chat starts with Swarm off, and the switch is per chat.
  const swarmByChat = new Map<string, boolean>();
  host.registerHandler('orchestration_get_swarm', async (args) => ({ enabled: swarmByChat.get(String(args.conversation_id)) ?? false }));
  host.registerHandler('orchestration_set_swarm', async (args) => {
    swarmByChat.set(String(args.conversation_id), args.enabled === true);
    return { enabled: args.enabled === true };
  });

  host.registerHandler('orchestration_get_settings', async () => orchestration.settings);
  host.registerHandler('orchestration_update_settings', async (args) => {
    Object.assign(orchestration.settings, args.settings ?? {});
    return orchestration.settings;
  });

  host.registerHandler('orchestration_builtin_roles', async () => defaultBuiltins.map((role) => {
    const override = builtinRouteOverrides.get(role.id);
    return override ? { ...role, candidates: override, routeCustomized: true } : { ...role, candidates: role.candidates.map((c) => ({ ...c })) };
  }));
  host.registerHandler('orchestration_list_roles', async () => customRoles);
  host.registerHandler('orchestration_known_models', async () => [
    { modelId: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex' },
  ]);
  host.registerHandler('orchestration_worker_models', async (args) => ({
    op: 'models.list',
    harnessId: String(args.harness_id ?? 'codex'),
    models: [{ id: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', isDefault: true, efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'high' }],
  }));
  host.registerHandler('orchestration_save_role', async (args) => {
    const input = (args.role ?? {}) as Record<string, unknown>;
    const candidates = Array.isArray(input.candidates)
      ? input.candidates.map((item, idx) => ({ position: idx, ...(typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {}) }))
      : defaultCandidates();
    const builtin = defaultBuiltins.find((r) => r.id === input.id);
    const mutationCapability = (builtin?.mutationCapability ?? input.mutationCapability ?? 'read_only') as 'read_only' | 'mutating';
    if (mutationCapability === 'read_only' && candidates.some((c: Record<string, unknown>) => c.interfaceMode !== 'managed' || !READ_ONLY_HARNESSES[String(c.harnessId ?? '')])) {
      throw { code: 'invalid_request', message: 'Read-only roles require a managed coding agent that enforces read-only access.', retryable: false } satisfies ServiceError;
    }
    if (builtin) {
      builtinRouteOverrides.set(builtin.id, candidates);
      return { ...builtin, candidates, builtIn: true, routeCustomized: true };
    }
    const saved = {
      id: (typeof input.id === 'string' && input.id ? input.id : null) ?? `role-custom-${customRoles.length + 1}`,
      builtIn: false,
      slug: String(input.name ?? 'custom-role').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name: String(input.name ?? 'Custom Role'),
      summary: String(input.summary ?? ''),
      instructions: String(input.instructions ?? ''),
      mutationCapability,
      plannerCapability: Boolean(input.plannerCapability),
      canDelegate: Boolean(input.canDelegate),
      skillId: typeof input.skillId === 'string' ? input.skillId : null,
      candidates,
    };
    const existingIdx = customRoles.findIndex((r) => r.id === saved.id);
    if (existingIdx >= 0) customRoles[existingIdx] = saved;
    else customRoles.push(saved);
    return saved;
  });
  host.registerHandler('orchestration_delete_role', async (args) => {
    const roleId = String(args.role_id ?? '');
    if (defaultBuiltins.some((r) => r.id === roleId)) {
      builtinRouteOverrides.delete(roleId);
      return;
    }
    const idx = customRoles.findIndex((r) => r.id === roleId);
    if (idx >= 0) customRoles.splice(idx, 1);
  });

  host.registerHandler('orchestration_list_all_skills', async () => discoveredSkills);
  host.registerHandler('orchestration_list_skills', async () => customSkills.map(({ body, ...summary }) => ({ ...summary, preview: body.trimStart().slice(0, 512) })));
  host.registerHandler('orchestration_get_skill', async (args) => {
    const found = customSkills.find((skill) => skill.id === args.skill_id);
    if (!found) throw { code: 'skill_unavailable', message: 'That skill is unavailable.', retryable: false };
    return found;
  });
  host.registerHandler('orchestration_save_skill', async (args) => {
    const input = (args.skill ?? {}) as Record<string, any>;
    const saved = {
      id: input.id ?? `skill-${customSkills.length + 1}`,
      name: String(input.name ?? 'Custom Skill'),
      slug: String(input.name ?? 'custom-skill').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      body: String(input.body ?? '# Skill\n'),
      createdAt: '2026-10-16T00:00:00Z',
      updatedAt: '2026-10-16T00:00:00Z',
    };
    const idx = customSkills.findIndex((s) => s.id === saved.id);
    if (idx >= 0) customSkills[idx] = saved;
    else customSkills.push(saved);
    return saved;
  });
  host.registerHandler('orchestration_delete_skill', async (args) => {
    const idx = customSkills.findIndex((s) => s.id === args.skill_id);
    if (idx >= 0) customSkills.splice(idx, 1);
  });
  host.registerHandler('orchestration_publish_skill', async () => skillInstallations);
  host.registerHandler('orchestration_skill_status', async () => skillInstallations);
  host.registerHandler('orchestration_install_skills', async () => skillInstallations);
  host.registerHandler('orchestration_read_skill', async (args) => `# ${String(args.name ?? 'Skill')}\n\nBundled skill instructions.\n`);
  host.registerHandler('orchestration_list_skill_files', async () => [{ path: 'SKILL.md', size: 128 }]);
  host.registerHandler('orchestration_read_skill_file', async (args) => `# ${String(args.name ?? 'Skill')}\n\nFile: ${String(args.path ?? 'SKILL.md')}\n`);

  host.registerHandler('coding_harness_usage_report', async (args) => ({
    ...usage,
    lookbackDays: Number(args.lookback_days ?? usage.lookbackDays),
  }));

  let backupPreferences: BackupPreferences = { enabled: false, interval_days: BACKUP_INTERVAL_OPTIONS[0] };
  host.registerHandler('storage_backup_preferences', async () => backupPreferences);
  host.registerHandler('storage_set_backup_preferences', async (args) => {
    backupPreferences = {
      enabled: typeof args.enabled === 'boolean' ? args.enabled : backupPreferences.enabled,
      interval_days: BACKUP_INTERVAL_OPTIONS.find((days) => days === args.interval_days) ?? backupPreferences.interval_days,
    };
    return backupPreferences;
  });
  let worktreeCleanupDays: number | null = null;
  host.registerHandler('storage_worktree_cleanup', async () => worktreeCleanupDays);
  host.registerHandler('storage_set_worktree_cleanup', async ({ days }) => {
    if (days === null || days === 15 || days === 30 || days === 60 || days === 90) worktreeCleanupDays = days;
    return worktreeCleanupDays;
  });
  host.registerHandler('storage_usage', async () => ({ totalBytes: workspace.storageBytes }));
  host.registerHandler('storage_reclaim', async () => {
    workspace.storageBytes = 12_000_000;
    return { totalBytes: workspace.storageBytes };
  });

  const permissions = {
    platform: 'macos' as const,
    accessibility: 'granted' as const,
    screenRecording: 'granted' as const,
    microphone: 'granted' as const,
    inputMonitoring: 'granted' as const,
  };
  host.registerHandler('permission_status', async () => permissions);
  host.registerHandler('request_permission_setup', async () => permissions);
  host.registerHandler('reveal_accessibility_app', (_args, label) => {
    if (label === 'console') return;
    throw { code: 'forbidden', message: 'Open this action from Exec Console.', retryable: false } satisfies ServiceError;
  });

  host.registerHandler('get_state', async () => ({
    state: { state: 'idle' as const, mode: null, session_id: null },
    error: null,
    muted: false,
  }));
  host.registerHandler('get_service_health', async () => [
    { service: 'core' as const, state: 'healthy' as const, message: 'Exec is ready.', retryable: false },
    { service: 'audio' as const, state: 'healthy' as const, message: 'Voice service is ready.', retryable: false },
  ]);
  host.registerHandler('restart_core_service', async () => undefined);
  host.registerHandler('restart_exec', async () => undefined);
  host.registerHandler('quit_exec', async () => undefined);
  host.registerHandler('cancel_console_close', async () => undefined);
  host.registerHandler('get_local_hostname', async () => 'exec-e2e-host.local');
  // The browser harness has no process table and cannot hold a machine awake.
  host.registerHandler('get_process_resources', async () => null);
  host.registerHandler('keep_awake_supported', async () => false);
  host.registerHandler('set_keep_awake', async () => false);
  host.registerHandler('ui_log', async () => undefined);
  let exportingDiagnostics = false;
  host.registerHandler('diagnostics_export', async (_args, label) => {
    if (label !== 'console') throw { code: 'forbidden', message: 'Open this action from Exec Console.', retryable: false } satisfies ServiceError;
    if (exportingDiagnostics) throw { code: 'busy', message: 'A report is already being prepared.', retryable: true } satisfies ServiceError;
    exportingDiagnostics = true;
    try {
      await Promise.resolve();
      return { fileName: 'Exec-diagnostics-20261205-091203.zip', issueUrl: 'https://github.com/example/exec/issues/new?title=Bug+report' };
    } finally {
      exportingDiagnostics = false;
    }
  });
  host.registerHandler('metric_record', async () => undefined);
  let usageDataEnabled = false;
  host.registerHandler('metrics_enabled', async () => ({ enabled: usageDataEnabled, lockedByEnvironment: false }));
  host.registerHandler('set_metrics_enabled', async (args) => {
    if (typeof args.enabled === 'boolean') usageDataEnabled = args.enabled;
    return { enabled: usageDataEnabled, lockedByEnvironment: false };
  });
}
