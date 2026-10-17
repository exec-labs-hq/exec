import { afterEach, describe, expect, test } from 'vitest';
import { appendWorker } from '../host/orchestration-stop.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });

type Worker = PlaywrightTauriHost['state']['orchestration']['threadRun']['workers'][number];

function hostWithTree(): PlaywrightTauriHost {
  const host = new PlaywrightTauriHost();
  hosts.push(host);
  const base = structuredClone(host.state.orchestration.threadRun.workers[0]!);
  const root: Worker = { ...base, id: 'worker-root', parentWorkerId: null, role: 'orchestrator', liveness: 'working' };
  const child: Worker = { ...base, id: 'worker-1', parentWorkerId: 'worker-root' as never, role: 'worker', liveness: 'working' };
  (host.state.orchestration.threadRun.workers as Worker[]).splice(0, 1, root, child);
  return host;
}
const call = (host: PlaywrightTauriHost, command: string, args: Record<string, unknown>) =>
  host.invoke('console', command, args) as Promise<Record<string, any>>;

describe('orchestration stop tree_version fence', () => {
  test('preview reports the current version and active scope', async () => {
    const host = hostWithTree();
    expect(await call(host, 'orchestration_stop_preview', { worker_id: 'worker-root' })).toMatchObject({
      targetKind: 'root_orchestrator', activeTargetCount: 2, activeDescendantCount: 1, treeVersion: 'tv-1',
    });
  });

  test.each([{}, { tree_version: 'tv-0' }, { tree_version: undefined }])('rejects a missing or wrong version %j', async (extra) => {
    const host = hostWithTree();
    await expect(call(host, 'orchestration_stop_scope', { worker_id: 'worker-root', ...extra })).rejects.toMatchObject({
      code: 'stop_operation_stale', message: 'Worker hierarchy changed since preview; refresh before stopping.',
    });
    expect(host.state.orchestration.threadRun.workers.map((w) => w.liveness)).toEqual(['working', 'working']);
  });

  test('a worker spawned after preview makes the previewed version stale until refreshed', async () => {
    const host = hostWithTree();
    const preview = await call(host, 'orchestration_stop_preview', { worker_id: 'worker-root' });
    const extra: Worker = { ...structuredClone(host.state.orchestration.threadRun.workers[1]!), id: 'worker-2' };
    appendWorker(host.state.orchestration, extra);

    await expect(call(host, 'orchestration_stop_scope', { worker_id: 'worker-root', tree_version: preview.treeVersion }))
      .rejects.toMatchObject({ code: 'stop_operation_stale' });
    const refreshed = await call(host, 'orchestration_stop_preview', { worker_id: 'worker-root' });
    expect(refreshed).toMatchObject({ activeTargetCount: 3, treeVersion: 'tv-2' });

    const started = await call(host, 'orchestration_stop_scope', { worker_id: 'worker-root', tree_version: refreshed.treeVersion });
    expect(started.operation.targetCount).toBe(3);
    expect(host.state.orchestration.threadRun.workers.map((w) => w.liveness)).toEqual(['stopped', 'stopped', 'stopped']);
  });
});
