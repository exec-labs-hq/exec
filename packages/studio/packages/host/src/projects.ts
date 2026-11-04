import { loadSession, type HostEvent, type ProjectSession } from "./session";
import { HostError } from "./errors";
export class Projects {
  readonly sessions = new Map<string, ProjectSession>();
  constructor(readonly emit: (event: HostEvent) => void) {}
  get(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new HostError("not_found", "This canvas is not open.");
    session.lastAccess = Date.now();
    return session;
  }
  async open(
    dir: string,
    wiringDir: string,
    blobDir: string,
    clientId: string,
    actor: string,
    readOnly = false,
  ) {
    if (!actor.startsWith("person:"))
      throw new HostError("invalid_arguments", "Canvas actor is invalid.");
    let session = [...this.sessions.values()].find((item) => item.dir === dir);
    if (session && session.readOnly !== readOnly) {
      if (session.clients.size || [...session.runs.values()].some((run) => run.phase === 'running'))
        throw new HostError('busy', 'Close this canvas before opening it again.');
      await session.dispose(session.readOnly);
      this.sessions.delete(session.id);
      session = undefined;
    }
    if (!session) {
      if (this.sessions.size >= 12) {
        const idle = [...this.sessions.values()]
          .filter(
            (item) =>
              !item.clients.size &&
              ![...item.runs.values()].some((run) => run.phase === "running") &&
              ![...item.project.generations.values()].some((record) =>
                ["pending", "running"].includes(String(record.get("state"))),
              ),
          )
          .sort((a, b) => a.lastAccess - b.lastAccess)[0];
        if (!idle) throw new HostError("busy", "Too many canvases are open.");
        await idle.dispose();
        this.sessions.delete(idle.id);
      }
      session = await loadSession(dir, wiringDir, blobDir, this.emit, readOnly);
      if (this.sessions.has(session.id)) {
        await session.dispose();
        throw new HostError(
          "conflict",
          "Two folders use the same canvas identity.",
        );
      }
      this.sessions.set(session.id, session);
    }
    if (session.wiringDir !== wiringDir || session.blobDir !== blobDir)
      throw new HostError(
        "invalid_arguments",
        "Canvas directories do not match.",
      );
    if (!session.clients.has(clientId) && session.clients.size >= 64)
      throw new HostError("busy", "Too many canvas clients are open.");
    const current = session.clients.get(clientId);
    if (current && current.actor !== actor)
      throw new HostError("invalid_arguments", "Canvas actor does not match.");
    session.clients.set(clientId, current ?? { actor, selection: [] });
    session.personHistory.state(clientId);
    return session;
  }
  /**
   * Forgets one idle project, flushing unless explicitly discarded. A project nobody has loaded is already
   * unloaded; one with a client, a running agent run or a pending image is busy and stays loaded.
   */
  async unload(id: string, discard = false, projectDir?: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    if (discard && session.dir !== projectDir)
      throw new HostError("invalid_arguments", "Canvas directories do not match.");
    if (
      session.clients.size ||
      [...session.runs.values()].some((run) => run.phase === "running") ||
      [...session.project.generations.values()].some((record) =>
        ["pending", "running"].includes(String(record.get("state"))),
      )
    )
      throw new HostError("busy", "This canvas is still in use.");
    await session.dispose(discard);
    this.sessions.delete(id);
  }
  async shutdown() {
    await Promise.all(
      [...this.sessions.values()].map((session) => session.dispose()),
    );
    this.sessions.clear();
  }
  async unloadIdle(now = Date.now()) {
    for (const [id, session] of this.sessions)
      if (
        !session.clients.size &&
        ![...session.runs.values()].some((run) => run.phase === "running") &&
        ![...session.project.generations.values()].some((record) =>
          ["pending", "running"].includes(String(record.get("state"))),
        ) &&
        !session.autosave.dirty &&
        now - session.lastAccess > 10 * 60 * 1000
      ) {
        await session.dispose();
        this.sessions.delete(id);
      }
  }
}
