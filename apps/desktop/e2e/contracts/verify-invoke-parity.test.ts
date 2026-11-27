import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
// @ts-expect-error ESM script module without d.ts
import { checkEventEmitters } from '../../../../scripts/protocol/execd-contract/events-check.mjs';
// @ts-expect-error ESM script module without d.ts
import { loadContracts } from '../../../../scripts/protocol/execd-contract/load.mjs';
// @ts-expect-error ESM script module without d.ts
import { checkShellRegistration } from '../../../../scripts/protocol/execd-contract/shell-check.mjs';
import { decodeLoopRunSnapshot } from '../../ui/features/loops/model/run-page-decode.js';
import { decodePlanBoard } from '../../ui/features/plans/model/plan-board.js';
import { decodeWorkspaceReviews } from '../../ui/features/reviews/model/review-report.js';
import { scanSource } from '../../ui/features/studio/__tests__/support/forbidden-source-scan.js';
import { parseAgentToolCapacity } from '../../ui/platform/tauri/agent-tool-capacity.js';
import { mintClerkSessionJwt } from '../fixtures/clerk-fapi.js';
import { createSeedState } from '../fixtures/seed-state.js';
import { extractActiveOrganization } from '../host/auth-org-handlers.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import {
  COMMAND_INVENTORY,
  COMMAND_INVENTORY_MAP,
  STUDIO_SHELL_COMMANDS,
} from './command-map.js';
import {
  validateCommandResponse,
  validateStudioConflict,
  validateStudioHistory,
  validateStudioOpenResult,
  validateStudioSyncEvent,
} from './dto-validators.js';
import { CORE_EVENT_NAMES, isKnownEventName, SHELL_EVENT_NAMES, validateEventPayload } from './event-map.js';

const e2eRoot = fileURLToPath(new URL('..', import.meta.url));

describe('Desktop E2E Scope-Aware Contract & DTO Parity Gate', () => {
  test('browser reattach uses the exact native and renderer event name', async () => {
    const native = readFileSync(join(e2eRoot, '../src-tauri/src/browser/popout.rs'), 'utf8');
    const renderer = readFileSync(join(e2eRoot, '../ui/platform/tauri/browser.ts'), 'utf8');
    expect(native).toContain('"browser://reattach"');
    expect(renderer).toContain("subscribe('browser://reattach', false)");
    const host = new PlaywrightTauriHost();
    try {
      await host.emit('browser://reattach', { label: 'browser-1' });
      expect(isKnownEventName('browser://reattached')).toBe(false);
    } finally { await host.dispose(); }
  });

  test('command and emitted-event parity fail closed on malformed nested payloads', () => {
    expect(() => validateCommandResponse('memory_candidate_get', { candidate: null, evidence: [] })).toThrow();
    expect(() => validateCommandResponse('exec_notification_summary', {
      unread: 0, openBySource: { loops: 'one' },
    })).toThrow();
    for (const event of ['studio://sync', 'studio://history', 'studio://conflict']) {
      expect(() => validateEventPayload(event, {})).toThrow();
    }
    expect(() => validateEventPayload('service:health', {
      service: 'core', state: 'invalid', message: 'Wait', retryable: true,
    })).toThrow();
  });

  test('command inventory counts match its scoped entries', () => {
    const coreCount = COMMAND_INVENTORY.commands.filter(entry => entry.scope === 'core').length;
    const shellCount = COMMAND_INVENTORY.commands.filter(entry => entry.scope === 'shell').length;
    expect(COMMAND_INVENTORY.command_count).toBe(coreCount + shellCount);
    expect(COMMAND_INVENTORY.core_command_count).toBe(coreCount);
    expect(COMMAND_INVENTORY.shell_command_count).toBe(shellCount);
    expect(COMMAND_INVENTORY.commands).toHaveLength(COMMAND_INVENTORY.command_count);
    expect(STUDIO_SHELL_COMMANDS).toHaveLength(56);
  });

  test('every command in command-inventory.generated.json is registered in PlaywrightTauriHost', async () => {
    const host = new PlaywrightTauriHost();
    try {
      const registered = new Set(host.registeredCommands());
      const missing = COMMAND_INVENTORY.commands
        .map((c) => c.name)
        .filter((name) => !registered.has(name));
      expect(missing).toEqual([]);

      for (const name of registered) {
        const entry = COMMAND_INVENTORY_MAP.get(name);
        expect(entry, `Registered command "${name}" must exist in COMMAND_INVENTORY_MAP`).toBeDefined();
      }
      for (const studioCmd of STUDIO_SHELL_COMMANDS) {
        expect(registered.has(studioCmd), `Studio command "${studioCmd}" must be registered`).toBe(true);
      }
    } finally {
      await host.dispose();
    }
  });

  test('shell registration and Rust event emitter contracts pass', async () => {
    const { operations, events } = await loadContracts();
    const shellCount = await checkShellRegistration(operations);
    const eventCount = await checkEventEmitters(events);
    expect(shellCount).toBe(COMMAND_INVENTORY.shell_command_count);
    expect(eventCount).toBe(15);
    for (const ev of events) {
      expect(CORE_EVENT_NAMES.has(ev.event)).toBe(true);
      expect(isKnownEventName(ev.event)).toBe(true);
    }
    for (const ev of SHELL_EVENT_NAMES) {
      expect(isKnownEventName(ev)).toBe(true);
    }
  });

  test('seed state and host responses satisfy DTO golden validators and renderer decoders', async () => {
    const host = new PlaywrightTauriHost();
    try {
      const bootstrap = await host.invoke('console', 'organization_bootstrap', {});
      validateCommandResponse('organization_bootstrap', bootstrap);

      const library = await host.invoke('console', 'library_list_files', {
        repository_id: 'repo-1', thread_id: 'wt-main',
      });
      expect(library).toEqual({
        files: [{
          name: 'README.md', path: '/workspace/.exec-threads/repo-1/wt-main/README.md',
          relativePath: 'README.md', updatedAt: host.state.nowMs,
        }],
        truncated: false, unavailable: false,
      });
      await expect(host.invoke('console', 'library_list_files', {
        repository_id: 'repo-1', thread_id: 'wt-archived',
      })).rejects.toThrow('Workspace unavailable');

      const loops = await host.invoke('console', 'loop_list', {});
      validateCommandResponse('loop_list', loops);

      const runDetail = await host.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: 'run-1' });
      validateCommandResponse('loop_run_get', runDetail);
      expect(decodeLoopRunSnapshot(runDetail).run.id).toBe('run-1');

      const board = await host.invoke('console', 'plan_board_list', { repository_id: 'repo-1' });
      validateCommandResponse('plan_board_list', board);
      expect(decodePlanBoard(board).projectName).toBe('exec-monorepo');

      const planFile = await host.invoke('console', 'plan_file_read', {
        repository_id: 'repo-1', folder: 'EXE-1-audit-plan', file: 'plan.md',
      });
      validateCommandResponse('plan_file_read', planFile);
      expect((planFile as { text: string }).text).toContain('exec: plan/v1');

      const planReviews = await host.invoke('console', 'review_plan_list', {
        repository_id: 'repo-1', folder: 'EXE-1-audit-plan',
      });
      validateCommandResponse('review_plan_list', planReviews);
      expect(decodeWorkspaceReviews(planReviews).reports).toHaveLength(1);
      expect(await host.invoke('console', 'review_plan_list', {
        repository_id: 'repo-1', folder: 'EXE-2-other-plan',
      })).toEqual({ reports: [] });

      await expect(host.invoke('console', 'plan_board_list', { repository_id: 'unknown-repo' })).rejects.toThrow();
      await expect(host.invoke('console', 'plan_file_read', {
        repository_id: 'unknown-repo', folder: 'EXE-1-audit-plan', file: 'plan.md',
      })).rejects.toThrow();
      await expect(host.invoke('console', 'plan_file_read', {
        repository_id: 'repo-1', folder: '2026-10-16-audit-plan', file: 'plan.md',
      })).rejects.toThrow();
      await expect(host.invoke('console', 'review_plan_list', {
        repository_id: 'unknown-repo', folder: 'EXE-1-audit-plan',
      })).rejects.toThrow();
      await expect(host.invoke('console', 'review_plan_list', {
        repository_id: 'repo-1', folder: '../escape',
      })).rejects.toThrow();

      const reviews = await host.invoke('console', 'review_workspace_list', { repository_id: 'repo-1', thread_id: 'wt-main' });
      validateCommandResponse('review_workspace_list', reviews);
      expect(decodeWorkspaceReviews(reviews).reports).toHaveLength(1);

      const memOverview = await host.invoke('console', 'memory_overview', {});
      validateCommandResponse('memory_overview', memOverview);

      const candDetail = await host.invoke('console', 'memory_candidate_get', { candidate_id: 'cand-1' });
      validateCommandResponse('memory_candidate_get', candDetail);

      const trajDetail = await host.invoke('console', 'memory_trajectory_get', { trajectory_id: 'traj-1' });
      validateCommandResponse('memory_trajectory_get', trajDetail);

      const orchThread = await host.invoke('console', 'orchestration_get_thread', { thread_id: 'wt-main' });
      validateCommandResponse('orchestration_get_thread', orchThread);

      const notifSummary = await host.invoke('console', 'exec_notification_summary', {});
      validateCommandResponse('exec_notification_summary', notifSummary);

      const usage = await host.invoke('console', 'coding_harness_usage_report', { lookback_days: 7 });
      validateCommandResponse('coding_harness_usage_report', usage);

      const browserCap = await host.invoke('console', 'browser_agent_capacity', {});
      expect(parseAgentToolCapacity(browserCap)).toEqual({ active: 0, limit: 4 });
      const initialMetrics = await host.invoke('console', 'metrics_enabled', {});
      validateCommandResponse('metrics_enabled', initialMetrics);
      expect(initialMetrics).toEqual({ enabled: false, lockedByEnvironment: false });
      const toggledMetrics = await host.invoke('console', 'set_metrics_enabled', { enabled: true });
      validateCommandResponse('set_metrics_enabled', toggledMetrics);
      expect(await host.invoke('console', 'metrics_enabled', {})).toEqual({ enabled: true, lockedByEnvironment: false });
    } finally {
      await host.dispose();
    }
  });

  test('Studio response validators enforce exact keys and types', () => {
    const validHistory = { revision: 1, canUndo: true, canRedo: false, undoLabel: 'Create', redoLabel: null };
    const validConflict = { externalChangedFiles: [], mergeConflicts: [] };
    validateStudioHistory(validHistory);
    validateStudioConflict(validConflict);
    validateStudioOpenResult({
      projectId: 'cp_12345678-1234-1234-1234-123456789abc',
      title: 'Canvas',
      update: 'AA==',
      history: validHistory,
      conflict: validConflict,
    });
    validateStudioSyncEvent({
      projectId: 'cp_12345678-1234-1234-1234-123456789abc',
      update: 'AA==',
      origin: { actor: 'person:user_1', label: 'Move' },
    });
    expect(() => validateStudioHistory({ ...validHistory, extra: 1 })).toThrow();
  });

  test('Clerk JWT minting and ActiveOrganization extraction preserve org id and role', () => {
    const seed = createSeedState({ signedIn: true, organizationRole: 'org:admin' });
    const token = mintClerkSessionJwt(seed.fapi);
    expect(extractActiveOrganization(token)).toEqual({ id: 'org_acme123', role: 'org:admin' });
    seed.fapi.activeOrganizationRole = 'org:member';
    const memberToken = mintClerkSessionJwt(seed.fapi);
    expect(extractActiveOrganization(memberToken)).toEqual({ id: 'org_acme123', role: 'org:member' });
  });

  test('no E2E file imports Studio host source or contains forbidden identifiers', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          offenders.push(...scanSource(full, readFileSync(full, 'utf8')));
        }
      }
    };
    walk(e2eRoot);
    expect(offenders).toEqual([]);
  });

  test('E2E Studio host enforces native studio_project_edit and pick_folder export capability bounds', async () => {
    const prevHostDir = process.env.EXEC_E2E_STUDIO_HOST_DIR;
    const tempHostDir = await mkdtemp(join(tmpdir(), 'parity-studio-host-'));
    await writeFile(join(tempHostDir, 'host.mjs'), [
      "import { createInterface } from 'node:readline';",
      "process.stdout.write('{\"t\":\"ready\"}\\n');",
      "const history = { revision: 1, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null };",
      "const conflict = { externalChangedFiles: [], mergeConflicts: [] };",
      "createInterface({ input: process.stdin }).on('line', (line) => {",
      "  const req = JSON.parse(line);",
      "  if (req.t === 'shutdown') process.exit(0);",
      "  const value = req.op === 'project.open'",
      "    ? { projectId: 'proj_1', title: 'Parity cut', update: 'AAAA', history, conflict }",
      "    : req.op === 'project.edit' ? { update: 'AAAA', history } : {};",
      "  process.stdout.write(JSON.stringify({ t: 'res', id: req.id, ok: true, value }) + '\\n');",
      "});",
    ].join('\n'));
    process.env.EXEC_E2E_STUDIO_HOST_DIR = tempHostDir;
    const host = new PlaywrightTauriHost();
    try {
      const created = await host.invoke('console', 'studio_project_create', {
        thread_id: 'wt-main', title: 'Parity cut', draft: true, editor: true,
      }) as { projectId: string; slug: string };
      await host.invoke('console', 'studio_project_open', {
        thread_id: 'wt-main', slug: created.slug, client_id: 'client-1', draft: true, editor_project_id: created.projectId,
      });
      await expect(host.invoke('console', 'studio_project_edit', {
        project_id: created.projectId, client_id: 'client-1',
        edit: { kind: 'media_settings', mediaKind: 'music', model: 'openrouter:test/music', params: { length_s: 30, instrumental: true } },
      })).resolves.toMatchObject({ update: expect.any(String) });
      await expect(host.invoke('console', 'studio_project_edit', {
        project_id: created.projectId, client_id: 'client-1', edit: { kind: 'unknown_edit_kind' },
      })).rejects.toMatchObject({ code: 'invalid_arguments' });

      const exportBase = { project_id: created.projectId, client_id: 'client-1', size: '1080p', fps: 30, quality: 'standard' };
      await expect(host.invoke('console', 'studio_export_start', {
        ...exportBase, folder: '/workspace/unpicked-exports',
      })).rejects.toMatchObject({ code: 'invalid_arguments' });
      const chosen = await host.invoke('console', 'pick_folder', { title: 'Choose export folder' }) as string;
      await expect(host.invoke('console', 'studio_export_start', {
        ...exportBase, folder: chosen,
      })).resolves.toMatchObject({ jobId: expect.stringMatching(/^exp_/) });
    } finally {
      await host.dispose();
      if (prevHostDir === undefined) delete process.env.EXEC_E2E_STUDIO_HOST_DIR;
      else process.env.EXEC_E2E_STUDIO_HOST_DIR = prevHostDir;
      await rm(tempHostDir, { recursive: true, force: true });
    }
  });
});
