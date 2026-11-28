import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readProject, writeProject } from "@exec-studio/project";
import { readText } from "@exec-studio/project/files";
import { computeVisibleBeatRanges, framesToSec, type Timeline } from "exec-video/model";
import { MotionImportError } from "exec-video/motion";
import { checkMediaContent, copyCheckedMedia } from "../copy-checked-media";
import { validateDocument } from "../document-validation";
import { HostError } from "../errors";
import {
  checkedPackageTimeline,
  MAX_PACKAGE_TEXT_BYTES,
  MOTION_PACKAGE_FILE,
  packageDependencies,
  packageSummary,
  timelineUsesMotion3D,
} from "./motion-package";
import type { MotionImportPlan } from "./motion-import-inspect";
import { verifyPackage3DContent } from "./motion-package-3d";
import { verifyDirectoryIdentity } from "./project-admission";

const MOTION3D_RENDERER_ABI = "motion3d-v1";

function parseMarker(text: string): { version: 1 | 2; rendererAbi?: string } {
  let marker: unknown;
  try {
    marker = JSON.parse(text);
  } catch {
    throw new MotionImportError("invalid", "The Exec motion project file is invalid.");
  }
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
    throw new MotionImportError("invalid", "The Exec motion project file is invalid.");
  }
  const rec = marker as Record<string, unknown>;
  if (rec.format !== "exec-motion") {
    throw new MotionImportError("invalid", "The Exec motion project file is invalid.");
  }
  if (rec.version === 1) return { version: 1 };
  if (rec.version === 2) {
    if (rec.rendererAbi === MOTION3D_RENDERER_ABI) {
      return { version: 2, rendererAbi: MOTION3D_RENDERER_ABI };
    }
    throw new MotionImportError("unsupported", "This 3D motion project requires a newer Exec 3D runtime.");
  }
  throw new MotionImportError("unsupported", "This version of the Exec motion project requires a newer version of Exec.");
}

type ImportCheck = () => Promise<void>;
async function loadPackage(directory: string, check: ImportCheck, verifyMedia: boolean) {
  await check();
  const marker = await readText(directory, MOTION_PACKAGE_FILE, 1024, true);
  if (marker === undefined) return undefined;
  const parsedMarker = parseMarker(marker);
  const loaded = await readProject(directory, { beforeRead: check, maxTextBytes: MAX_PACKAGE_TEXT_BYTES }).catch((error: unknown) => {
    if (error instanceof HostError) throw error;
    throw new MotionImportError("invalid", "The Exec motion project files are invalid or incomplete.");
  });
  try {
    await check();
    if (loaded.conflicts.length) throw new MotionImportError("invalid", "The project has unresolved file changes.");
    validateDocument(loaded.project);
    const timeline = checkedPackageTimeline(loaded.project);
    if (parsedMarker.version === 1 && timelineUsesMotion3D(timeline)) {
      throw new MotionImportError("invalid", "This motion project uses 3D scenes without a v2 package marker.");
    }
    const dependencies = await packageDependencies(directory, loaded.project, timeline, check);
    await verifyPackage3DContent(directory, dependencies, check);
    if (verifyMedia) for (const media of dependencies) await checkMediaContent(directory, media, check);
    const summary = packageSummary(loaded.project, timeline, loaded.fileHashes, dependencies, marker);
    return { ...loaded, timeline, dependencies, summary };
  } catch (error) {
    loaded.project.doc.destroy();
    if (error instanceof HostError && error.code === "limit") {
      throw new MotionImportError("unsupported", error.message);
    }
    throw error;
  }
}

const MAX_PREVIEW_ENTRIES = 128;

function previewPlan(timeline: Timeline, summary: { title: string; snapshotHash: string; durationFrames: number }): MotionImportPlan {
  const { width, height, fps } = timeline.settings;
  const placements: MotionImportPlan["placements"][number][] = [];
  const soundtracks: MotionImportPlan["soundtracks"][number][] = [];
  const controls = new Map<string, MotionImportPlan["controls"][number]>();
  const tracks = new Map(timeline.tracks.map((track) => [track.id, track.order]));
  const sources = new Map<string, number>();
  for (const clip of timeline.clips) {
    if (clip.type === "motion" && clip.sourceGroupId) {
      sources.set(clip.sourceGroupId, (sources.get(clip.sourceGroupId) ?? 0) + 1);
    }
  }
  let beatsCount = 0;
  let truncated = false;
  for (const clip of timeline.clips) {
    const startSeconds = framesToSec(clip.start, fps);
    const durationSeconds = framesToSec(clip.dur, fps);
    if (clip.type === "media" && clip.mediaKind === "audio" && clip.src) {
      if (soundtracks.length < MAX_PREVIEW_ENTRIES) {
        soundtracks.push({ id: clip.id, path: clip.name || `Audio ${clip.src.hash.slice(0, 6)}`, startSeconds, durationSeconds, volume: clip.gain });
      } else truncated = true;
    }
    if (clip.type !== "motion") continue;
    const sharedSource = (sources.get(clip.sourceGroupId ?? "") ?? 0) > 1;
    const visibleBeats = computeVisibleBeatRanges(clip, fps).length;
    if (placements.length < MAX_PREVIEW_ENTRIES) placements.push({
      id: clip.id, name: clip.name || clip.id, kind: clip.scope === "overlay" ? "root_overlay" : "composition",
      sourcePath: clip.sourcePath ?? `media/${clip.source.hash.slice(0, 2)}/${clip.source.hash}.${clip.source.ext}`,
      startSeconds, durationSeconds, sourceInSeconds: (clip.inMs ?? 0) / 1000,
      trackIndex: tracks.get(clip.track) ?? 0, sharedSource, beatsCount: visibleBeats,
    });
    else truncated = true;
    beatsCount += visibleBeats;
    for (const def of clip.paramDefs) {
      const existing = controls.get(def.key);
      if (existing) {
        if (!sharedSource) existing.scope = "instance";
      } else if (controls.size < MAX_PREVIEW_ENTRIES) {
        controls.set(def.key, { key: def.key, label: def.label, type: def.type, scope: sharedSource ? "shared" : "instance" });
      } else truncated = true;
    }
  }
  return {
    title: summary.title,
    snapshotHash: summary.snapshotHash,
    canvas: { width, height, fps, durationSeconds: framesToSec(summary.durationFrames, fps) },
    placements,
    soundtracks,
    controls: [...controls.values()],
    unboundControls: [],
    beatsCount,
    warnings: truncated ? [{ code: "preview_limit", message: "Open the project to see all its scenes, audio clips, and controls." }] : [],
  };
}

export async function inspectMotionPackage(directory: string, root: BigIntStats, checkLive: () => void, verifyMedia: boolean) {
  const loaded = await loadPackage(directory, async () => {
    checkLive();
    await verifyDirectoryIdentity(directory, root);
  }, verifyMedia);
  if (!loaded) return undefined;
  try {
    return previewPlan(loaded.timeline, loaded.summary);
  } finally {
    loaded.project.doc.destroy();
  }
}

export async function stageMotionPackage(
  sourceDirectory: string,
  sourceRoot: BigIntStats,
  stageDirectory: string,
  expectedSnapshotHash: string,
  checkLive: () => void,
) {
  const stageRoot = await verifyDirectoryIdentity(stageDirectory);
  const check = async () => {
    checkLive();
    await verifyDirectoryIdentity(stageDirectory, stageRoot);
    await verifyDirectoryIdentity(sourceDirectory, sourceRoot);
  };
  const loaded = await loadPackage(sourceDirectory, check, false);
  const stale = {
    kind: "error" as const, reason: "stale_source" as const,
    message: "Files in this folder changed during import. Review the folder again.",
  };
  if (!loaded) return stale;
  try {
    if (loaded.summary.snapshotHash !== expectedSnapshotHash) return stale;
    const destination = join(stageDirectory, "project");
    await check();
    await mkdir(destination, { mode: 0o700 });
    const destinationRoot = await verifyDirectoryIdentity(destination);
    const checkDestination = async () => {
      await check();
      await verifyDirectoryIdentity(destination, destinationRoot);
    };
    for (const media of loaded.dependencies) {
      try {
        await copyCheckedMedia(sourceDirectory, destination, media, checkDestination);
      } catch (error) {
        if (error instanceof HostError && error.code === "corrupt_media") return stale;
        throw error;
      }
    }
    const projectId = `cp_${randomUUID()}`;
    loaded.project.meta.set("id", projectId);
    await writeProject(destination, loaded.project, { beforeWrite: checkDestination, maxTextBytes: MAX_PACKAGE_TEXT_BYTES });
    await checkDestination();
    return { kind: "project" as const, projectId, title: loaded.summary.title, snapshotHash: expectedSnapshotHash };
  } finally {
    loaded.project.doc.destroy();
  }
}
