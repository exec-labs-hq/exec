import { setInterval, clearInterval } from "node:timers";
import type { LeaseScope } from "@exec-studio/sync";
import { HostError } from "./errors";
import type { ProjectSession } from "./session";
import { logWarn } from "./log";

export class RunReservations {
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly session: ProjectSession) {
    this.timer = setInterval(() => {
      try {
        this.renew();
      } catch {
        logWarn("canvas-reservation", "Canvas reservation could not renew.");
      }
    }, 10000);
  }

  check(actor: string, scope: LeaseScope) {
    const page =
      "page" in scope
        ? scope.page
        : this.session.editor.graph.closest(
            scope.node,
            (node) => node.type === "CANVAS",
          )?.id;
    if (
      actor.startsWith("agent:") &&
      [...this.session.runs.values()].some(
        (run) =>
          run.phase === "running" && run.actor !== actor && run.pageId === page,
      )
    )
      throw new HostError(
        "busy",
        "Another run is working on this canvas page.",
      );
    this.renew();
    this.session.leases.check(actor, scope);
  }

  stop() {
    clearInterval(this.timer);
  }

  private renew() {
    for (const run of this.session.runs.values()) {
      if (run.phase !== "running") continue;
      try {
        this.session.leases.renew(run.leaseId, run.actor);
      } catch (error) {
        if ((error as { code?: string }).code !== "not_found") throw error;
        run.leaseId = this.session.leases.acquire(
          run.actor,
          { page: run.pageId },
          "Agent canvas run",
        ).id;
      }
    }
  }
}
