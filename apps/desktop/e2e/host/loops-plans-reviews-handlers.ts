import type { PlaywrightTauriHost } from './tauri-host.js';
import { LoopRunLedger } from './loop-run-ledger.js';

export function registerLoopsPlansAndReviewsHandlers(host: PlaywrightTauriHost): void {
  const { loops, plans, reviews } = host.state;

  host.registerHandler('loop_list', async () => loops.definitions);

  host.registerHandler('loop_save', async (args) => {
    const action = String(args.action ?? 'create');
    if (action === 'create') {
      const id = `loop-${loops.definitions.length + 1}`;
      const repoId = String(args.repository_id ?? 'repo-1');
      const repo = host.state.workspace.repositories.find((r) => r.id === repoId);
      const settings = (args.settings ?? {}) as Record<string, any>;
      loops.definitions.unshift({
        loopId: id,
        repositoryId: repoId,
        repositoryName: repo?.name ?? 'exec-monorepo',
        name: String(args.name ?? 'New Loop'),
        goal: String(args.goal ?? ''),
        schedule: (args.schedule ?? null) as any,
        state: 'enabled',
        timeLimitSeconds: Number(args.time_limit_seconds ?? 3600),
        nextDueAtMs: (args.schedule ? host.state.nowMs + 3600_000 : null) as any,
        version: 1,
        harnessId: settings.harnessId ?? 'codex',
        modelId: settings.modelId ?? 'gpt-5.2-codex',
        effort: settings.effort ?? 'high',
        planPolicy: settings.planPolicy ?? 'agent',
        deleteWorkspaceOnAchieved: settings.deleteWorkspaceOnAchieved ?? true,
        isolationMode: settings.isolationMode ?? 'project_worktree',
        planRef: (args.plan_ref ?? null) as any,
        completedAtMs: null,
        pause: null as any,
        latestRunId: null as any,
        latestRunPhase: null as any,
        latestRunNeedsHuman: false,
        latestRunVerdict: null as any,
      });
    } else {
      const found = loops.definitions.find((l) => l.loopId === args.loop_id);
      if (found) {
        if (typeof args.name === 'string') found.name = args.name;
        if (typeof args.goal === 'string') found.goal = args.goal;
        if (args.state === 'enabled' || args.state === 'paused') {
          found.state = args.state;
          found.pause = args.state === 'paused' ? { source: 'user', reason: null, pursuitId: null } as any : null as any;
        }
        if (args.schedule !== undefined) found.schedule = args.schedule as any;
        if (typeof args.time_limit_seconds === 'number') found.timeLimitSeconds = args.time_limit_seconds;
        found.version += 1;
      }
    }
    await host.emit('exec://loops-changed', {});
  });

  host.registerHandler('loop_archive', async (args) => {
    const id = String(args.loop_id ?? '');
    loops.definitions = loops.definitions.filter((l) => l.loopId !== id);
    await host.emit('exec://loops-changed', {});
  });

  const runLedger = new LoopRunLedger(host);
  host.registerHandler('loop_get', async (args) => ({ runs: runLedger.list(String(args.loop_id)) }));
  host.registerHandler('loop_run_list', async (args) => runLedger.list(String(args.loop_id)));
  host.registerHandler('loop_run_get', async (args) => runLedger.get(String(args.loop_id), String(args.run_id)));
  host.registerHandler('loop_run_start', async (args) => {
    const receipt = runLedger.start(args);
    if (receipt.admitted) {
      if (args.resume_pursuit_id) {
        const source = host.state.loops.runDetail;
        if (source.run.pursuitId === args.resume_pursuit_id) await host.emit('exec://loop-run-changed', { runId: source.run.id });
      }
      await host.emit('exec://loop-run-changed', { runId: receipt.runId! });
      await host.emit('exec://loops-changed', {});
    }
    return receipt;
  });

  const PLAN_FOLDER_RE = /^EXE-[1-9]\d*-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const PLAN_FILE_RE = /^(?:plan|request|(?:design|technical)-prd-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
  const requireRepo = (args: Record<string, unknown>) => {
    const repoId = String(args.repository_id ?? '');
    const repo = host.state.workspace.repositories.find((entry) => entry.id === repoId);
    if (!repo) throw new Error('Repository unavailable');
    return repo;
  };
  const requirePlanFolder = (args: Record<string, unknown>) => {
    const folder = String(args.folder ?? '');
    if (folder.length > 80 || !PLAN_FOLDER_RE.test(folder)) throw new Error('Invalid plan folder');
    return folder;
  };

  host.registerHandler('plan_board_list', async (args) => {
    const repo = requireRepo(args);
    return repo.id === 'repo-1' ? plans.board : { project_name: repo.name, truncated: false, items: [] };
  });

  host.registerHandler('plan_file_read', async (args) => {
    const repo = requireRepo(args);
    const folder = requirePlanFolder(args);
    const file = String(args.file ?? '');
    if (file.length > 80 || !PLAN_FILE_RE.test(file)) throw new Error('Invalid plan file');
    const text = repo.id === 'repo-1' ? plans.files.get(`${folder}/${file}`) : undefined;
    if (text === undefined) throw new Error('Plan file not found');
    return { text };
  });

  host.registerHandler('review_workspace_list', async (args) => {
    requireRepo(args);
    return reviews.workspace;
  });
  host.registerHandler('review_plan_list', async (args) => {
    const repo = requireRepo(args);
    const folder = requirePlanFolder(args);
    const reports = repo.id === 'repo-1'
      ? reviews.workspace.reports.filter((report) => report.plan_folder === folder)
      : [];
    return { reports };
  });
}
