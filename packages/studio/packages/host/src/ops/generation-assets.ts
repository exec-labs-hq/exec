import { writeGenerations } from "@exec-studio/project";
import { createOrigin, type Origin } from "@exec-studio/sync";
import type * as Y from "yjs";
import { HostError } from "../errors";
import type { AssetClaim, GenerationOutput, GenerationRequest } from "../generation-schema";
import { logWarn } from "../log";
import type { ProjectSession } from "../session";
import { assertCapacity, newRecord } from "./generation-record";
import { generationChanged, isOpen } from "./generation-state";
import { resolveAudioRefs } from "./generation-timeline-audio";
import { mediaKindOf } from "./media";

function saveGenerationClaim(session: ProjectSession) {
  return session.textOperation(() => writeGenerations(session.wiringDir, session.project));
}

export function lookupAssetGeneration(session: ProjectSession, claim: AssetClaim) {
  for (const [generationId, record] of session.project.generations) {
    if (record.get("assetRequestKey") !== claim.key) continue;
    if (record.get("assetRequestFingerprint") !== claim.fingerprint) {
      throw new HostError("generation_request_conflict", "This request ID already belongs to a different generation.");
    }
    return { replay: generationId };
  }
  return undefined;
}

export async function beginAssetGeneration(
  session: ProjectSession,
  id: string,
  request: GenerationRequest,
  origin: Origin,
  claim: AssetClaim,
) {
  const replay = lookupAssetGeneration(session, claim);
  if (replay) return replay;
  if (session.readOnly || session.autosave.paused) {
    throw new HostError("conflict", "Resolve project file conflicts before generating media.");
  }
  assertCapacity(session, id);
  const refs = request.kind === "voice" ? resolveAudioRefs(session, request.refs) : [];
  const record = newRecord(session, id, origin, request, refs, { mode: "asset", placeholders: [] });
  record.set("assetRequestKey", claim.key);
  record.set("assetRequestFingerprint", claim.fingerprint);
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Record video asset generation" }),
    () => session.project.generations.set(id, record),
  );
  try {
    // The provider call starts only after the project-local claim is durable.
    await saveGenerationClaim(session);
  } catch {
    void logWarn("video-generation", "Video asset request could not be saved.");
    throw new HostError("unavailable", "The request could not be saved. Check the project and try again.");
  }
  generationChanged(session, id, record);
  return { placeholders: [], filled: [], refs };
}

export async function completeAssetGeneration(
  session: ProjectSession,
  record: Y.Map<unknown> | undefined,
  id: string,
  audio: boolean,
  outputs: GenerationOutput[],
  costUsd?: string,
  partial?: true,
) {
  const [output] = outputs;
  const media = output && session.project.media.get(output.hash);
  if (!record || partial || outputs.length !== 1 || !media
    || (output.kind === "audio") !== audio
    || mediaKindOf(media) !== (audio ? "audio" : "image")
    || media.get("ext") !== output.ext) {
    throw new HostError("invalid_arguments", "The generated media result is incomplete.");
  }
  // A failed save leaves the request open for the runner to settle with the provider's cost.
  try {
    await session.save();
  } catch {
    void logWarn("video-generation", "Generated video media could not be saved.");
    throw new HostError("unavailable", "The generated media could not be saved.");
  }
  session.assertLive();
  if (session.project.generations.get(id) !== record || !isOpen(record.get("state"))) {
    throw new HostError("conflict", "The generation request is already finished.");
  }
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Complete video asset generation" }),
    () => {
      record.set("state", "done");
      record.set("outputs", [output.hash]);
      record.set("asset", output.kind === "audio"
        ? { hash: output.hash, ext: output.ext, durationMs: output.durationMs }
        : { hash: output.hash, ext: output.ext, width: output.width, height: output.height });
      if (costUsd !== undefined) record.set("costUsd", costUsd);
    },
  );
  generationChanged(session, id, record);
  // The blob and media index are durable. Autosave can retry the terminal history.
  await saveGenerationClaim(session).catch(() => {
    void logWarn("video-generation", "Video asset completion history could not be saved.");
  });
  return { nodeIds: [] };
}
