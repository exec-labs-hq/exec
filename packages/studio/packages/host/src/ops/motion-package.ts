import { mediaKindForExt, mediaRelativePath, maxBytesForMediaKind, readTimeline, timelineReferencedSources } from "@exec-studio/project";
import { hashBytes, statFile } from "@exec-studio/project/files";
import type { ProjectDoc } from "@exec-studio/sync";
import { evaluateTimelineFindings, SHA1_HEX_RE, timelineDurationFrames, type Timeline } from "exec-video/model";
import { MAX_MOTION_HTML_BYTES } from "exec-video/motion";
import { HostError } from "../errors";
import { mediaByteSizes } from "./timeline-validate";

export const MOTION_PACKAGE_FILE = "motion-project.json";
export const MOTION_PACKAGE_MARKER = '{ "format": "exec-motion", "version": 1 }\n';
export const MOTION_PACKAGE_MARKER_V2 = '{ "format": "exec-motion", "version": 2, "rendererAbi": "motion3d-v1" }\n';
const MAX_MOTION3D_BYTES = 131_072;
const MAX_FONT_BYTES = 4 * 1024 * 1024;
const MAX_GLB_BYTES = 33_554_432;
const MAX_PACKAGE_MEDIA_BYTES = 512 * 1024 * 1024;
export const MAX_PACKAGE_TEXT_BYTES = 32 * 1024 * 1024;
const MAX_PACKAGE_DEPENDENCIES = 2048;

const packageLimit = () => new HostError("limit", "A motion project folder supports up to 2,048 media files and 512 MB of media.");

interface Dependency { file: string; hash: string; bytes: number }

export function timelineUsesMotion3D(timeline: Timeline): boolean {
  return timeline.clips.some((c) => c.type === "motion" && c.source.ext === "motion3d");
}

function mediaLimit(ext: string): number {
  if (ext === "html") return MAX_MOTION_HTML_BYTES;
  if (ext === "motion3d") return MAX_MOTION3D_BYTES;
  if (ext === "woff2") return MAX_FONT_BYTES;
  if (ext === "glb") return MAX_GLB_BYTES;
  const kind = mediaKindForExt(ext);
  return kind ? maxBytesForMediaKind(kind) : 0;
}

export function checkedPackageTimeline(project: ProjectDoc): Timeline {
  const timeline = readTimeline(project.doc);
  if (timeline.clips.length === 0) {
    throw new HostError("invalid_arguments", "Add at least one clip before saving a motion project.");
  }
  if (timeline.clips.some((clip) => clip.type === "media" && clip.pending)) {
    throw new HostError("busy", "Wait for media generation to finish before saving the project.");
  }
  const issue = evaluateTimelineFindings(timeline, { blobBytes: mediaByteSizes(project) })
    .find((finding) => finding.level === "error");
  if (issue) throw new HostError("invalid_arguments", issue.message);
  return timeline;
}

/** Include the media shelf and unregistered source and font blobs, never caches or original imports. */
export async function packageDependencies(
  directory: string,
  project: ProjectDoc,
  timeline: Timeline,
  check: () => Promise<void> | void,
): Promise<Dependency[]> {
  if (project.media.size > MAX_PACKAGE_DEPENDENCIES) throw packageLimit();
  const byPath = new Map<string, { hash: string; ext: string; bytes?: number }>();
  for (const [hash, media] of project.media) {
    const ext = String(media.get("ext"));
    const file = mediaRelativePath(hash, ext);
    byPath.set(file, { hash, ext, bytes: Number(media.get("bytes")) });
  }
  for (const { hash, ext, bytes } of timelineReferencedSources(timeline)) {
    if (!SHA1_HEX_RE.test(hash) || !mediaLimit(ext)) {
      throw new HostError("invalid_arguments", "The timeline has an unsupported source file.");
    }
    const file = `media/${hash.slice(0, 2)}/${hash}.${ext}`;
    const known = byPath.get(file);
    if (known?.bytes !== undefined && bytes !== undefined && known.bytes !== bytes) {
      throw new HostError("corrupt_media", "Project media references disagree about the file size.");
    }
    if (!known || known.bytes === undefined) byPath.set(file, { hash, ext, bytes });
    if (byPath.size > MAX_PACKAGE_DEPENDENCIES) throw packageLimit();
  }
  const list: Dependency[] = [];
  let total = 0;
  for (const [file, ref] of [...byPath].sort(([left], [right]) => left.localeCompare(right))) {
    await check();
    const stat = await statFile(directory, file, true).catch(() => undefined);
    if (!stat || stat.size <= 0 || stat.size > mediaLimit(ref.ext) ||
        (ref.bytes !== undefined && stat.size !== ref.bytes)) {
      throw new HostError("corrupt_media", "A project media file is missing or changed.", { file });
    }
    total += stat.size;
    if (total > MAX_PACKAGE_MEDIA_BYTES) throw packageLimit();
    list.push({ file, hash: ref.hash, bytes: stat.size });
  }
  return list;
}

export function packageSummary(
  project: ProjectDoc,
  timeline: Timeline,
  textHashes: Record<string, string>,
  dependencies: readonly Dependency[],
  markerText = timelineUsesMotion3D(timeline) ? MOTION_PACKAGE_MARKER_V2 : MOTION_PACKAGE_MARKER,
) {
  return {
    title: String(project.meta.get("title")),
    durationFrames: timelineDurationFrames(timeline.clips),
    fps: timeline.settings.fps,
    files: 1 + Object.keys(textHashes).length + dependencies.length,
    snapshotHash: hashBytes(JSON.stringify([
      markerText,
      Object.entries(textHashes).sort(([left], [right]) => left.localeCompare(right)),
      dependencies.map(({ file, hash, bytes }) => [file, hash, bytes]),
    ])),
  };
}
