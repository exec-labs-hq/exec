import { createOrigin } from "@exec-studio/sync";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import {
  beginGeneration,
  completeGeneration,
  failGeneration,
} from "./generation";
import { completeTranscribeGeneration } from "./generation-transcribe";
import type { TranscribeCompletePayload } from "../generation-schema";
import { beginRetry, retrySource } from "./generation-retry";
import {
  generationSettings,
  setGenerationChips,
} from "./generation-settings";
import { generationStatus, progressGeneration } from "./generation-state";
import { failPendingTimelineClips, settlePendingTimelineClips } from "./timeline";
import type { MediaSettingsKind } from "../schema";

/**
 * The generation.* operation branch moved out of runtime.ts (297 lines) unchanged,
 * plus progress and status. Arguments were already validated by parseArgs.
 */
export function dispatchGeneration(
  session: ProjectSession,
  op: string,
  args: Record<string, unknown>,
): unknown {
  if (op === "generation.begin") {
    const actor = args.actor as string,
      runId = args.runId as string | undefined;
    const clientId = args.clientId as string | undefined;
    if (actor.startsWith("person:")) {
      if (!clientId || runId)
        throw new HostError(
          "invalid_arguments",
          "Canvas image actor is invalid.",
        );
      session.person(clientId, actor);
    } else if (!actor.startsWith("agent:") || clientId) {
      throw new HostError(
        "invalid_arguments",
        "Canvas image actor is invalid.",
      );
    }
    if (
      runId &&
      (session.runs.get(runId)?.actor !== actor ||
        session.runs.get(runId)?.phase !== "running")
    )
      throw new HostError("busy", "Canvas run is not active.");
    const origin = createOrigin({ actor, clientId, runId, label: "Generate images" });
    const retryOf = args.retryOf as string | undefined;
    if ((retryOf === undefined) === (args.request === undefined))
      throw new HostError(
        "invalid_arguments",
        "Send either a new image request or an image to retry.",
      );
    if (retryOf)
      return beginRetry(session, args.generationId as string, retryOf, origin);
    return beginGeneration(
      session,
      args.generationId as string,
      args.request as Parameters<typeof beginGeneration>[2],
      origin,
    );
  }
  if (op === "generation.complete") {
    if (args.transcribe !== undefined) {
      return completeTranscribeGeneration(
        session,
        args.generationId as string,
        args.transcribe as TranscribeCompletePayload,
        args.costUsd as string | undefined,
      );
    }
    const outputs = args.outputs as Parameters<typeof completeGeneration>[2];
    const done = completeGeneration(
      session,
      args.generationId as string,
      outputs,
      args.costUsd as string | undefined,
      args.partial as true | undefined,
    );
    settlePendingTimelineClips(session, args.generationId as string, outputs[0], done.nodeIds[0]);
    return done;
  }
  if (op === "generation.fail") {
    const failed = failGeneration(
      session,
      args.generationId as string,
      args.code as string,
      args.message as string,
      args.costUsd as string | undefined,
      args.jobId as string | undefined,
    );
    failPendingTimelineClips(session, args.generationId as string);
    return failed;
  }
  if (op === "generation.progress")
    return progressGeneration(
      session,
      args.generationId as string,
      args.done as number,
    );
  if (op === "generation.retry_source") {
    const { request, total } = retrySource(session, args.generationId as string);
    return { request, total };
  }
  if (op === "generation.settings")
    return generationSettings(
      session,
      (args.kind as MediaSettingsKind | undefined) ?? "image",
    );
  if (op === "generation.chips")
    return setGenerationChips(session, {
      clientId: args.clientId as string,
      kind: args.kind as MediaSettingsKind,
      model: args.model as string | null | undefined,
      params: args.params as Record<string, unknown> | undefined,
      setByPerson: args.setByPerson as string[] | undefined,
    });
  if (op === "generation.status")
    return generationStatus(session, args.generationId as string);
  throw new HostError("invalid_arguments", "Unknown canvas operation.");
}
