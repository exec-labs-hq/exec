import type { ProjectDoc } from "@exec-studio/sync";
import { createProjectReplica } from "./project-replica.js";
import type { createProjectQueue } from "./project-queue.js";
import type { SessionMedia } from "./session-media.js";

type ReplicaOptions = Parameters<typeof createProjectReplica>[1];

/** What the session lends the replica; admission and drain come from the one project queue. */
export type SessionReplicaPorts = Omit<ReplicaOptions, "admit" | "loadFont"> & {
  readonly queue: Pick<ReturnType<typeof createProjectQueue>, "admit" | "drain">;
};

/** Creates the sole replica with its queue admission and the optional deferred media callbacks. */
export function createSessionReplica(project: ProjectDoc, ports: SessionReplicaPorts, media: SessionMedia) {
  const { queue, ...options } = ports;
  return createProjectReplica(project, {
    ...options,
    ...media.replicaOptions,
    admit: (update, label) => {
      const accepted = queue.admit(update, label);
      if (accepted) void queue.drain().catch(() => undefined);
      return accepted;
    },
  });
}
