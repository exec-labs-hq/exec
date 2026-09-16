import type { TeamLoop } from './contracts.js';

/** Remote rows remain ordered as the workspace projection returned them. */
export function remoteTeamLoops(
  loops: readonly TeamLoop[],
  localLoopIds: ReadonlySet<string>,
): TeamLoop[] {
  return loops.filter((loop) => !localLoopIds.has(loop.id));
}
