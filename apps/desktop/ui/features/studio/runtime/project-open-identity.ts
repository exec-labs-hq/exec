interface Ports {
  tabProjectId: string;
  clientId: string;
  /** The existing finite native close; the only native port used. */
  close: (args: { project_id: string; client_id: string }) => Promise<unknown>;
}

/**
 * Open-reply identity for one session. A reply for a different project is refused before any
 * document, replica or history exists, and the exact client the Host opened under the returned id
 * stays owned here until its close succeeds. No timer, retry, registry or rebind.
 */
export function createOpenIdentity(ports: Ports) {
  // The unresolved returned project id of a refused open. Never replaced.
  let foreign: string | null = null;
  // Some earlier open matched the saved project (a replica and admitted bytes may exist).
  let verifiedOwn = false;
  // A confirmed mismatch with no verified own open and no later uncertain attempt.
  let foreignOnly = false;
  const closeForeign = async (projectId: string) => {
    await ports.close({ project_id: projectId, client_id: ports.clientId });
  };
  return {
    /** Before every native open: settle a pending foreign client once; refuse (throw) if that fails. */
    async beforeOpen(): Promise<void> {
      if (foreign !== null) {
        await closeForeign(foreign);
        foreign = null;
      }
      foreignOnly = false;
    },
    /** Right after the open reply, before the epoch check. false = mismatch, one exact close attempted. */
    async verify(returnedProjectId: string): Promise<boolean> {
      if (returnedProjectId === ports.tabProjectId) {
        verifiedOwn = true;
        foreignOnly = false;
        return true;
      }
      foreign = returnedProjectId;
      foreignOnly = !verifiedOwn;
      try {
        await closeForeign(returnedProjectId);
        foreign = null;
      } catch {
        // uncertain detach: the id stays owned for manual cleanup
      }
      return false;
    },
    /** Manual cleanup: closes the held id once; it is cleared only after a successful close. */
    async release(): Promise<void> {
      if (foreign === null) return;
      await closeForeign(foreign);
      foreign = null;
    },
    get confirmedForeignOnly() {
      return foreignOnly;
    },
    get pending() {
      return foreign;
    },
  };
}

/** Native answers `not_found` when it holds no such project or client, which is the same state a successful close leaves. */
const NOTHING_REGISTERED = 'not_found';

interface CloseNativePorts {
  /** Settles a foreign client an earlier refused open may still hold; its failure keeps that client owned. */
  release: () => Promise<void>;
  /** Whether this session's own client may exist natively: it was started and its open was not a confirmed mismatch. */
  owned: () => boolean;
  close: () => Promise<unknown>;
}

/**
 * Closes everything this session holds natively, returned foreign client first. A client native never registered
 * (the open failed, or it was already released) is already closed, exactly as native's own cleanup worker counts it,
 * so closing a canvas that never opened can finish. Any other failure still propagates, because the client may then
 * still be registered.
 */
export async function closeNativeClient({ release, owned, close }: CloseNativePorts): Promise<void> {
  await release();
  if (!owned()) return;
  try {
    await close();
  } catch (reason) {
    if ((reason as { code?: unknown } | null)?.code !== NOTHING_REGISTERED) throw reason;
  }
}
