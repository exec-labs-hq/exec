import * as Y from "yjs";
import { projectDocFrom, type ProjectDoc } from "@exec-studio/sync";
import { writeProject } from "@exec-studio/project";
import { writeOnce } from "@exec-studio/project/files";
import { hasConflictingAgentRunLease } from "../admission";
import { copyCheckedMedia } from "../copy-checked-media";
import { DuplicateStage } from "../duplicate-stage";
import { HostError } from "../errors";
import { logWarn } from "../log";
import type { ProjectSession } from "../session";
import {
  checkedPackageTimeline,
  MAX_PACKAGE_TEXT_BYTES,
  MOTION_PACKAGE_FILE,
  MOTION_PACKAGE_MARKER,
  MOTION_PACKAGE_MARKER_V2,
  packageDependencies,
  packageSummary,
  timelineUsesMotion3D,
} from "./motion-package";

interface VideoPackageArgs {
  clientId?: string;
  callerActor?: string;
  stageDirectory: string;
  stageLease: { token: string };
}

async function snapshotVideo(session: ProjectSession, callerActor: string | undefined, checkLive: () => void) {
  return session.textOperation(async () => {
    session.binding.flush();
    if (session.conflicts.length || session.mergeConflicts.length || (await session.changedFiles()).length) {
      throw new HostError("conflict", "Resolve the project file changes before saving a motion project.");
    }
    if (hasConflictingAgentRunLease(session, callerActor)) {
      throw new HostError("agent_busy", "The agent is still editing the timeline.");
    }
    if ([...session.project.generations.values()].some((record) =>
      ["pending", "running"].includes(String(record.get("state"))))) {
      throw new HostError("busy", "Wait for media generation to finish before saving the project.");
    }
    checkLive();
    const snapshot = projectDocFrom(new Y.Doc());
    try {
      Y.applyUpdate(snapshot.doc, Y.encodeStateAsUpdate(session.project.doc));
      return snapshot;
    } catch (error) {
      snapshot.doc.destroy();
      throw error;
    }
  });
}

async function writePackage(sourceDir: string, snapshot: ProjectDoc, stage: DuplicateStage) {
  const check = () => stage.check();
  const timeline = checkedPackageTimeline(snapshot);
  const dependencies = await packageDependencies(sourceDir, snapshot, timeline, check);
  for (const media of dependencies) {
    await copyCheckedMedia(sourceDir, stage.dir, media, check);
  }
  await check();
  const markerText = timelineUsesMotion3D(timeline) ? MOTION_PACKAGE_MARKER_V2 : MOTION_PACKAGE_MARKER;
  const marker = await writeOnce(stage.dir, MOTION_PACKAGE_FILE, markerText);
  if (!marker) throw new HostError("conflict", "The motion project destination is not empty.");
  const { fileHashes } = await writeProject(stage.dir, snapshot, { beforeWrite: check, maxTextBytes: MAX_PACKAGE_TEXT_BYTES });
  await check();
  return packageSummary(snapshot, timeline, fileHashes, dependencies, markerText);
}

/** Capture on the edit queue, then stream immutable media without blocking other Studio operations. */
export class VideoPackageJobs {
  private readonly active = new Map<string, Promise<unknown>>();

  async begin(session: ProjectSession, args: VideoPackageArgs, deadline: number, isStopping: () => boolean) {
    const checkLive = () => {
      if (isStopping()) throw new HostError("unavailable", "The project is closing.");
      if (Date.now() > deadline) throw new HostError("timeout", "Saving the motion project timed out.");
    };
    try {
      if (this.active.size >= 2 || this.active.has(session.id)) {
        throw new HostError("busy", "Another motion project is already being saved.");
      }
      if (args.clientId !== undefined) session.client(args.clientId);
      const stage = await DuplicateStage.capture(args.stageDirectory, args.stageLease.token, checkLive);
      const snapshot = await snapshotVideo(session, args.callerActor, checkLive);
      session.activeOperations += 1;
      const future = writePackage(session.dir, snapshot, stage)
        .catch(async (error) => {
          await logWarn("motion-package", "Motion project files could not be copied.");
          throw error;
        })
        .finally(() => {
          snapshot.doc.destroy();
          session.activeOperations -= 1;
          this.active.delete(session.id);
        });
      this.active.set(session.id, future);
      // A failure may arrive before the caller has unwrapped the admitted job.
      void future.catch(() => undefined);
      return { future };
    } catch (error) {
      await logWarn("motion-package", "Motion project save could not start.");
      throw error;
    }
  }

  async drain(): Promise<void> {
    await Promise.allSettled(this.active.values());
  }
}
