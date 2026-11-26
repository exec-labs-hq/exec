import { verifyNativeTarget, type NativeTarget } from "./native-target";
import { disposeHeadlessRendererIfIdle } from "@exec-studio/core/io/formats/raster";
import { loadSession, type HostEvent, type ProjectSession } from "./session";
import { HostError } from "./errors";
import { holdsUnsettledState } from "./eviction";
import { isProjectEmpty } from "@exec-studio/sync";

interface ClosingSession {
  session: ProjectSession;
  dir: string;
  finish: Promise<void>;
}

export class Projects {
  readonly sessions = new Map<string, ProjectSession>();
  private readonly closingById = new Map<string, ClosingSession>();
  private readonly closingByDir = new Map<string, Promise<void>>();
  constructor(readonly emit: (event: HostEvent) => void) {}

  private isBusy(session: ProjectSession): boolean {
    return (
      session.clients.size > 0 ||
      session.activeOperations > 0 ||
      [...session.runs.values()].some((run) => run.phase === "running") ||
      [...session.project.generations.values()].some((record) =>
        ["pending", "running"].includes(String(record.get("state"))),
      )
    );
  }

  private trackClosing(
    session: ProjectSession,
    finish: Promise<void>,
  ): Promise<void> {
    const previous = this.closingByDir.get(session.dir);
    const chained = previous
      ? previous.catch(() => undefined).then(() => finish)
      : finish;
    const settled = chained.finally(async () => {
      if (this.closingById.get(session.id)?.finish === settled) {
        this.closingById.delete(session.id);
      }
      if (this.closingByDir.get(session.dir) === settled) {
        this.closingByDir.delete(session.dir);
      }
      if (this.sessions.size === 0 && this.closingByDir.size === 0) {
        await disposeHeadlessRendererIfIdle();
      }
    });
    void settled.catch(() => undefined);
    this.closingById.set(session.id, {
      session,
      dir: session.dir,
      finish: settled,
    });
    this.closingByDir.set(session.dir, settled);
    return settled;
  }

  get(id: string) {
    const session = this.sessions.get(id);
    if (!session || session.isClosing)
      throw new HostError("not_found", "This canvas is not open.");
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
    nativeTarget?: NativeTarget,
  ) {
    if (!actor.startsWith("person:"))
      throw new HostError("invalid_arguments", "Canvas actor is invalid.");
    const closingDir = this.closingByDir.get(dir);
    if (closingDir) await closingDir.catch(() => undefined);

    let session = [...this.sessions.values()].find((item) => item.dir === dir);
    if (session) verifyNativeTarget(session.project, nativeTarget);
    if (session && (session.isClosing || session.readOnly !== readOnly)) {
      if (!session.isClosing && this.isBusy(session))
        throw new HostError("busy", "Close this canvas before opening it again.");
      await session.dispose(session.isClosing || session.readOnly).catch(() => undefined);
      this.sessions.delete(session.id);
      session = undefined;
    }
    if (!session) {
      if (this.sessions.size >= 12) {
        const idle = [...this.sessions.values()]
          .filter((item) => !item.isClosing && !this.isBusy(item) && !holdsUnsettledState(item))
          .sort((a, b) => a.lastAccess - b.lastAccess)[0];
        if (!idle) throw new HostError("busy", "Too many canvases are open.");
        const { failed, finish } = await idle.beginDispose(idle.readOnly);
        if (failed) {
          await this.trackClosing(idle, finish);
          return session as never;
        }
        this.sessions.delete(idle.id);
        this.trackClosing(idle, finish);
      }
      session = await loadSession(dir, wiringDir, blobDir, this.emit, readOnly, nativeTarget);
      const closingSameId = this.closingById.get(session.id);
      if (closingSameId) await closingSameId.finish.catch(() => undefined);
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
   * Settles durable state on the caller's turn and returns an off-tail `{ future }` for final
   * preview encoding and teardown. Absent projects resolve immediately; busy ones stay loaded.
   */
  async beginUnload(
    id: string,
    discard = false,
    projectDir?: string,
    requireEmpty = false,
  ): Promise<{ future: Promise<void> }> {
    const session = this.sessions.get(id);
    if (requireEmpty) {
      if (!discard || !projectDir) throw new HostError("invalid_arguments", "Choose the canvas draft to close.");
      if (!session && !this.closingById.has(id)) throw new HostError("not_found", "Canvas is not open.");
      if (!session || session.dir !== projectDir || session.isClosing || this.isBusy(session)
        || session.conflicts.length || session.mergeConflicts.length) {
        throw new HostError("conflict", "This canvas could not be confirmed empty. Open it again before closing.");
      }
      session.binding.flush();
      if (!isProjectEmpty(session.project) || (await session.changedFiles()).length) {
        throw new HostError("conflict", "This canvas could not be confirmed empty. Open it again before closing.");
      }
    }
    if (!session) {
      const closing = this.closingById.get(id);
      if (!closing) return { future: Promise.resolve() };
      if ((discard || projectDir !== undefined) && closing.dir !== projectDir)
        throw new HostError("invalid_arguments", "Canvas directories do not match.");
      if (discard) {
        closing.session.preview.cancel();
        return { future: closing.finish.catch(() => undefined) };
      }
      return { future: closing.finish };
    }
    if ((discard || projectDir !== undefined) && session.dir !== projectDir)
      throw new HostError("invalid_arguments", "Canvas directories do not match.");
    if (this.isBusy(session))
      throw new HostError("busy", "This canvas is still in use.");
    if (
      !discard &&
      !session.isClosing &&
      (session.conflicts.length > 0 || session.mergeConflicts.length > 0)
    ) {
      throw new HostError(
        "conflict",
        "Canvas has unsaved changes waiting on a file conflict.",
      );
    }
    const { failed, finish } = await session.beginDispose(discard);
    if (failed) return { future: this.trackClosing(session, finish) };
    this.sessions.delete(id);
    return { future: this.trackClosing(session, finish) };
  }

  /**
   * Releases a session only when it has no clients, running agents, paid generations, operations,
   * unsaved edits or conflicts. Never discards: the normal save-then-close path runs, so an
   * unexpected failure still leaves the saved files authoritative. Returns the settling work when it was released.
   */
  private async evictIfClean(session: ProjectSession): Promise<Promise<void> | undefined> {
    if (session.isClosing || this.isBusy(session) || holdsUnsettledState(session)) return undefined;
    const { failed, finish } = await session.beginDispose(session.readOnly);
    if (failed) {
      this.trackClosing(session, finish);
      return undefined;
    }
    this.sessions.delete(session.id);
    return this.trackClosing(session, finish);
  }

  /**
   * Runs on the dispatch tail, so no new work is admitted while it decides. Resolves true once no
   * session is loaded or closing, which is the only state in which the host may be stopped.
   */
  async evictAllClean(): Promise<boolean> {
    const settling: Promise<void>[] = [];
    for (const session of [...this.sessions.values()]) {
      const closing = await this.evictIfClean(session);
      if (closing) settling.push(closing);
    }
    await Promise.allSettled(settling);
    return this.sessions.size === 0 && this.closingByDir.size === 0;
  }

  async unload(id: string, discard = false, projectDir?: string) {
    const { future } = await this.beginUnload(id, discard, projectDir);
    await future;
  }

  async shutdown() {
    let failure: unknown;
    await Promise.all([
      ...[...this.sessions.values()].map(async (session) => {
        try {
          await session.dispose();
        } catch (error) {
          failure ??= error;
          await session.dispose(true).catch(() => undefined);
        }
      }),
      ...[...this.closingById.values()].map((item) =>
        item.finish.catch(() => undefined),
      ),
    ]);
    this.sessions.clear();
    if (failure !== undefined) throw failure;
  }

  async beginUnloadIdle(now = Date.now()): Promise<Promise<void>[]> {
    const settling: Promise<void>[] = [];
    for (const session of [...this.sessions.values()]) {
      if (
        !this.isBusy(session) &&
        !holdsUnsettledState(session) &&
        now - session.lastAccess > 10 * 60 * 1000
      ) {
        const closing = await this.evictIfClean(session);
        if (closing) settling.push(closing);
      }
    }
    if (settling.length === 0 && this.sessions.size === 0 && this.closingByDir.size === 0) {
      await disposeHeadlessRendererIfIdle();
    }
    return settling;
  }

  async unloadIdle(now = Date.now()) {
    await Promise.allSettled(await this.beginUnloadIdle(now));
  }
}
