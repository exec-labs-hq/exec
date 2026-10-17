import type { PlaywrightTauriHost } from '../../host/tauri-host.js';

export type TreeWorker = PlaywrightTauriHost['state']['orchestration']['threadRun']['workers'][number];

/** Replaces the seeded run with a root orchestrator (conv-main) and one working child. */
export function seedManagedTree(host: PlaywrightTauriHost): { root: TreeWorker; child: TreeWorker } {
  const base = structuredClone(host.state.orchestration.threadRun.workers[0]!);
  const root: TreeWorker = {
    ...base, id: 'worker-root', conversationId: 'conv-main', parentWorkerId: null, role: 'orchestrator',
    roleId: 'role-orchestrator', roleName: 'Orchestrator', title: 'Playwright Integration',
    headline: 'Coordinating verification suite', liveness: 'working', statusState: 'working',
  };
  const child: TreeWorker = {
    ...base, id: 'worker-1', conversationId: 'conv-worker-1', parentWorkerId: 'worker-root' as never, role: 'worker',
    title: 'Verify auth module', headline: 'Verifying session epochs', liveness: 'working', statusState: 'working',
  };
  (host.state.orchestration.threadRun.workers as TreeWorker[]).splice(0, Infinity, root, child);
  return { root, child };
}
