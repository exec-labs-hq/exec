/** Bounded SIGTERM -> grace -> SIGKILL for a detached child's own process group. */

export const PROCESS_GROUP_GRACE_MS = 300;

export interface GroupTermination {
  /** Immediate SIGKILL of the whole group; safe to call repeatedly and from `process.on('exit')`. */
  readonly killNow: () => void;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Group already gone or never formed.
  }
}

/** Signals only the group led by `pid`, never the caller's own group. */
export function terminateProcessGroup(pid: number | undefined, graceMs = PROCESS_GROUP_GRACE_MS): GroupTermination {
  if (pid === undefined || pid <= 1) return { killNow: () => undefined };
  let timer: NodeJS.Timeout | null = null;
  let killed = false;
  const killNow = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (killed) return;
    killed = true;
    signalGroup(pid, 'SIGKILL');
  };
  signalGroup(pid, 'SIGTERM');
  timer = setTimeout(killNow, graceMs);
  timer.unref();
  return { killNow };
}
