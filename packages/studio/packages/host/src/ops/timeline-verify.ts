import { readTimeline } from "@exec-studio/project";
import { statFile } from "@exec-studio/project/files";
import {
  SHA1_HEX_RE,
  timelineDurationFrames,
  validate,
  type Clip,
  type MotionClip,
  type ParamDef,
  type SourceRef,
  type Track,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { mediaByteSizes } from "./timeline-validate";

export interface TimelineVerifyFinding {
  level: "error" | "warn";
  code: string;
  clip?: string;
  message: string;
}

const LOUD_MUSIC_UNDER_SPEECH_DB = -10;

function paramMatchesDef(value: unknown, def: ParamDef): boolean {
  if (def.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    if (def.min !== undefined && value < def.min) return false;
    if (def.max !== undefined && value > def.max) return false;
    return true;
  }
  if (def.type === "bool") return typeof value === "boolean";
  if (typeof value !== "string") return false;
  if (def.type === "enum" && def.options && !def.options.includes(value)) return false;
  return true;
}

function verifyMotionParams(clip: MotionClip, out: TimelineVerifyFinding[]): void {
  const defs = new Map(clip.paramDefs.map((d) => [d.key, d]));
  for (const [key, val] of Object.entries(clip.params)) {
    const def = defs.get(key);
    if (!def || !paramMatchesDef(val, def)) {
      out.push({
        level: "error",
        code: "motion_params",
        clip: clip.id,
        message: `Motion clip "${clip.id}" parameter "${key}" disagrees with paramDefs.`,
      });
    }
  }
}

async function sourceExistsOnDisk(session: ProjectSession, ref: SourceRef): Promise<boolean> {
  if (!SHA1_HEX_RE.test(ref.hash) || !/^[a-z0-9]{1,8}$/u.test(ref.ext)) return false;
  const rel = `media/${ref.hash.slice(0, 2)}/${ref.hash}.${ref.ext}`;
  const stat = await statFile(session.dir, rel, true).catch(() => undefined);
  return Boolean(stat && stat.size > 0);
}

function checkVisualGapsAndPastEnd(
  clips: Clip[],
  trackMap: Map<string, Track>,
  durationF: number,
  out: TimelineVerifyFinding[],
): void {
  if (durationF === 0) return;
  const visualSpans: Array<{ start: number; end: number }> = [];
  for (const clip of clips) {
    const track = trackMap.get(clip.track);
    if (!track) continue;
    if (track.kind === "video" || (clip.type === "motion" && clip.scope === "full")) {
      visualSpans.push({ start: clip.start, end: clip.start + clip.dur });
    }
  }
  if (visualSpans.length === 0) return;
  visualSpans.sort((a, b) => a.start - b.start || a.end - b.end);
  let coveredUntil = 0;
  let visualEndF = 0;
  for (const span of visualSpans) {
    if (span.start > coveredUntil) {
      out.push({
        level: "warn",
        code: "gap",
        message: `Video coverage has a gap from frame ${coveredUntil} to ${span.start}.`,
      });
    }
    if (span.end > coveredUntil) coveredUntil = span.end;
    if (span.end > visualEndF) visualEndF = span.end;
  }
  if (durationF > visualEndF) {
    for (const clip of clips) {
      if (clip.start + clip.dur > visualEndF) {
        out.push({
          level: "warn",
          code: "past_end",
          clip: clip.id,
          message: `Clip "${clip.id}" ends at frame ${clip.start + clip.dur}, past video end (${visualEndF}).`,
        });
      }
    }
  }
}

export async function verifyTimelineOp(
  session: ProjectSession,
): Promise<{ findings: TimelineVerifyFinding[] }> {
  const timeline = readTimeline(session.project.doc);
  const findings: TimelineVerifyFinding[] = [];
  for (const v of validate(timeline, { blobBytes: mediaByteSizes(session.project) })) {
    findings.push({ level: "error", code: v.code, ...(v.id ? { clip: v.id } : {}), message: v.message });
  }

  const trackMap = new Map(timeline.tracks.map((t) => [t.id, t]));
  const durationF = timelineDurationFrames(timeline.clips);

  for (const track of timeline.tracks) {
    if (track.muted && timeline.clips.some((c) => c.track === track.id)) {
      findings.push({
        level: "warn",
        code: "muted_track",
        message: `Track "${track.name}" (${track.id}) is muted while holding clips.`,
      });
    }
  }

  let hasAudible = false;
  for (const clip of timeline.clips) {
    if (clip.dur < 3) {
      findings.push({
        level: "warn",
        code: "short_clip",
        clip: clip.id,
        message: `Clip "${clip.id}" is shorter than 3 frames (${clip.dur}f).`,
      });
    }
    const track = trackMap.get(clip.track);
    if (clip.type === "media") {
      if (!clip.src) {
        findings.push({
          level: "error",
          code: "missing_src",
          clip: clip.id,
          message: `Media clip "${clip.id}" has no resolved source.`,
        });
      } else {
        if (!(await sourceExistsOnDisk(session, clip.src))) {
          findings.push({
            level: "error",
            code: "missing_media",
            clip: clip.id,
            message: `Media file for clip "${clip.id}" (${clip.src.hash}) is missing on disk.`,
          });
        }
        if (track && !track.muted && clip.gain > 0) {
          if (clip.mediaKind === "audio" || (clip.mediaKind === "video" && !clip.muteSource && clip.src.hasAudio)) {
            hasAudible = true;
          }
        }
      }
    } else if (clip.type === "motion") {
      verifyMotionParams(clip, findings);
      if (!clip.source?.hash) {
        findings.push({ level: "error", code: "missing_src", clip: clip.id, message: `Motion clip "${clip.id}" has no source.` });
      } else if (!(await sourceExistsOnDisk(session, clip.source))) {
        findings.push({ level: "error", code: "missing_media", clip: clip.id, message: `Motion source "${clip.source.hash}" is missing.` });
      }
      for (const asset of Object.values(clip.assets)) {
        if (!(await sourceExistsOnDisk(session, asset))) {
          findings.push({ level: "error", code: "missing_media", clip: clip.id, message: `Motion asset "${asset.hash}" is missing.` });
        }
      }
    }
  }

  if (durationF > 0 && !hasAudible) {
    findings.push({ level: "warn", code: "silent", message: "Project has clips but no audible audio." });
  }

  checkVisualGapsAndPastEnd(timeline.clips, trackMap, durationF, findings);

  const voiceClips = timeline.clips.filter((c) => {
    const t = trackMap.get(c.track);
    return t && t.kind === "voice" && !t.muted && c.type === "media" && c.gain > 0;
  });
  const musicClips = timeline.clips.filter((c) => {
    const t = trackMap.get(c.track);
    return t && t.kind === "music" && !t.muted && c.type === "media" && c.gain > 0;
  });
  for (const mClip of musicClips) {
    if (mClip.type !== "media") continue;
    const mTrack = trackMap.get(mClip.track)!;
    const effDb = mTrack.gainDb + 20 * Math.log10(mClip.gain);
    if (effDb <= LOUD_MUSIC_UNDER_SPEECH_DB) continue;
    const overlapsVoice = voiceClips.some(
      (vClip) => vClip.start < mClip.start + mClip.dur && vClip.start + vClip.dur > mClip.start,
    );
    if (overlapsVoice) {
      findings.push({
        level: "warn",
        code: "speech_over_music",
        clip: mClip.id,
        message: `Music clip "${mClip.id}" (${effDb.toFixed(1)} dB) overlaps speech above ${LOUD_MUSIC_UNDER_SPEECH_DB} dB.`,
      });
    }
  }

  return { findings };
}
