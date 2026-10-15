import type { StudioProjectView } from "../model/project-view.js";
import { canvasDiskConflict } from "../model/disk-conflict.js";
import type { EventPayloadMap } from "../../../platform/tauri/event-contract.js";
import type { subscribeProjectEvents } from "./project-subscriptions.js";

type Handlers = Pick<
  Parameters<typeof subscribeProjectEvents>[0],
  | "onSync"
  | "onHistory"
  | "onConflict"
  | "onSaved"
  | "onSaveFailed"
  | "onProjectState"
>;

interface Ports {
  epoch: number;
  apply: (update: string) => void;
  history: (state: StudioProjectView["history"], epoch: number) => void;
  update: (patch: Partial<StudioProjectView>) => void;
}

/** Event reactions for one captured recovery epoch; each only patches the view. */
export function sessionEventHandlers(ports: Ports): Handlers {
  return {
    onSync: (event) => ports.apply(event.update),
    onHistory: (event) => ports.history(event.history, ports.epoch),
    onConflict: (event) =>
      ports.update({ diskConflict: canvasDiskConflict(event.conflict) }),
    onSaved: () => ports.update({ saveError: null }),
    onSaveFailed: (event) => ports.update({ saveError: event.message }),
    onProjectState: (event) => {
      // Canonical payload: {projectId, state: "missing"} (contracts 2.1).
      if (event.state === "missing") ports.update({ state: "missing" });
    },
  };
}

/** The typed host event callback: restarting and failed pause, ready may recover, starting is ignored. */
export function hostStateHandler(ports: {
  reconnecting: () => void;
  failed: () => void;
  ready: () => void;
}): (event: EventPayloadMap["studio://host"]) => void {
  return (event) => {
    if (event.state === "restarting") ports.reconnecting();
    else if (event.state === "failed") ports.failed();
    else if (event.state === "ready") ports.ready();
  };
}
