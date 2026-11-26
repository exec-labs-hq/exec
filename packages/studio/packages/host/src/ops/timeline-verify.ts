import { readTimeline } from "@exec-studio/project";
import { statFile } from "@exec-studio/project/files";
import {
  evaluateTimelineFindings,
  motionAssetSources,
  SHA1_HEX_RE,
  type SourceRef,
  type TimelineVerifyFinding,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { mediaByteSizes } from "./timeline-validate";

export type { TimelineVerifyFinding };

async function sourceExistsOnDisk(session: ProjectSession, ref: SourceRef): Promise<boolean> {
  if (!SHA1_HEX_RE.test(ref.hash) || !/^[a-z0-9]{1,8}$/u.test(ref.ext)) return false;
  const rel = `media/${ref.hash.slice(0, 2)}/${ref.hash}.${ref.ext}`;
  const stat = await statFile(session.dir, rel, true).catch(() => undefined);
  return Boolean(stat && stat.size > 0);
}

export async function verifyTimelineOp(
  session: ProjectSession,
): Promise<{ findings: TimelineVerifyFinding[] }> {
  const timeline = readTimeline(session.project.doc);
  const findings = evaluateTimelineFindings(timeline, { blobBytes: mediaByteSizes(session.project) });

  for (const clip of timeline.clips) {
    if (clip.type === "media" && clip.src) {
      if (!(await sourceExistsOnDisk(session, clip.src))) {
        findings.push({
          level: "error",
          code: "missing_media",
          clip: clip.id,
          message: `Media file for clip "${clip.id}" (${clip.src.hash}) is missing on disk.`,
        });
      }
    } else if (clip.type === "motion") {
      if (clip.source?.hash && !(await sourceExistsOnDisk(session, clip.source))) {
        findings.push({
          level: "error",
          code: "missing_media",
          clip: clip.id,
          message: `Motion source "${clip.source.hash}" is missing.`,
        });
      }
      for (const asset of motionAssetSources(clip)) {
        if (!(await sourceExistsOnDisk(session, asset))) {
          findings.push({
            level: "error",
            code: "missing_media",
            clip: clip.id,
            message: `Motion asset "${asset.hash}" is missing.`,
          });
        }
      }
    }
  }

  return { findings };
}
