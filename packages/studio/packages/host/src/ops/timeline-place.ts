import { computeImageHash } from "@exec-studio/scene-graph";
import {
  isClipKindAllowedOnTrack,
  type CaptionClip,
  type Clip,
  type MediaClip,
  type MotionClip,
  type NewClip,
  type SourceRef,
  type TimelineEditErrorCode,
  type TimelineSettings,
  type Track,
} from "exec-video/model";
import type { ProjectSession } from "../session";
import { getMotionBlockMeta, instantiateMotionBlock, sanitizeMotionHtml } from "./motion-contract";
import { collectProjectBrand, resolveMotionImageAssets } from "./motion-uidemo";
import { resolveDirectMediaSource, resolveNodeMediaSource, type ResolvedMediaSource } from "./timeline-validate";

export class OpFailure extends Error {
  constructor(readonly code: TimelineEditErrorCode, message: string) {
    super(message);
  }
}

export function failOp(code: TimelineEditErrorCode, message: string): never {
  throw new OpFailure(code, message);
}

export function requireTrack(tracks: Track[], id: string, checkLocked = false): Track {
  const track = tracks.find((t) => t.id === id);
  if (!track) failOp("not_found", `Track "${id}" was not found.`);
  if (checkLocked && track.locked) failOp("locked", `Track "${id}" is locked.`);
  return track;
}

export type RawMediaSourceRef =
  | SourceRef
  | { hash: string; ext?: string; durationMs?: number; w?: number; h?: number; fps?: number; hasAudio?: boolean; node?: string }
  | { node: string }
  | { id: string }
  | string;

export function resolveOpSource(
  session: ProjectSession,
  src: RawMediaSourceRef,
): ResolvedMediaSource {
  const res =
    typeof src === "string"
      ? resolveNodeMediaSource(session, src)
      : "hash" in src
        ? resolveDirectMediaSource(session, src)
        : "node" in src
          ? resolveNodeMediaSource(session, src.node)
          : resolveNodeMediaSource(session, src.id);
  if (!res.ok) failOp(res.code, res.message);
  return res.value;
}

export function buildPlacedClip(
  session: ProjectSession,
  allocId: (requested?: string) => string,
  track: Track,
  startFrame: number,
  raw: NewClip,
  settings?: TimelineSettings,
  pendingBlobs?: Map<string, string>,
): Clip {
  if (!raw || typeof raw !== "object" || (raw as { failed?: unknown }).failed === true) {
    failOp("invalid_op", "New clip definition is invalid.");
  }
  const base = {
    id: allocId(raw.id),
    track: track.id,
    start: startFrame,
    dur: raw.dur,
    ...(raw.name !== undefined ? { name: raw.name } : {}),
    ...(raw.pending !== undefined ? { pending: raw.pending } : {}),
  };
  if (raw.type === "media") {
    let mediaKind = raw.mediaKind;
    let resolvedSrc: SourceRef | null = null;
    if (raw.src && (typeof raw.src === "object" || typeof raw.src === "string")) {
      const resolved = resolveOpSource(session, raw.src as RawMediaSourceRef);
      if (mediaKind && mediaKind !== resolved.mediaKind) {
        failOp("invalid_op", `Clip mediaKind "${mediaKind}" does not match source kind "${resolved.mediaKind}".`);
      }
      mediaKind = resolved.mediaKind;
      resolvedSrc = resolved.src;
    } else if (!raw.pending) {
      failOp("violation", "Media clip requires src or pending generation id.");
    }
    const built: MediaClip = {
      ...base,
      type: "media",
      mediaKind,
      src: resolvedSrc,
      inMs: raw.inMs ?? 0,
      speed: raw.speed ?? 1,
      gain: raw.gain ?? 1,
      fadeInF: raw.fadeInF ?? 0,
      fadeOutF: raw.fadeOutF ?? 0,
      fit: raw.fit ?? "cover",
      muteSource: raw.muteSource ?? false,
      ...(raw.stillMotion !== undefined ? { stillMotion: raw.stillMotion } : {}),
      ...(raw.transition !== undefined ? { transition: structuredClone(raw.transition) } : {}),
    };
    if (!isClipKindAllowedOnTrack(built, track.kind)) {
      failOp("track_kind", `Cannot place ${built.mediaKind} clip on ${track.kind} track.`);
    }
    return built;
  }
  if (raw.type === "motion") {
    let source = raw.source ? structuredClone(raw.source) : { hash: "", ext: "html" };
    let paramDefs = structuredClone(raw.paramDefs ?? []);
    let params = structuredClone(raw.params ?? {});
    let scope = raw.scope;
    let scene: MotionClip['scene'];
    if (raw.blockId && !source.hash) {
      let inst: ReturnType<typeof instantiateMotionBlock>;
      try {
        inst = instantiateMotionBlock(raw.blockId, params, {
          width: settings?.width ?? 1920,
          height: settings?.height ?? 1080,
          brand: collectProjectBrand(session),
        });
      } catch {
        failOp("not_found", `Motion block "${raw.blockId}" was not found.`);
      }
      const sanitized = sanitizeMotionHtml(inst.html);
      if (!sanitized.ok) failOp("violation", sanitized.findings[0]?.message ?? "Motion block is invalid.");
      const bytes = Buffer.from(sanitized.html, "utf8");
      const hash = computeImageHash(bytes);
      source = { hash, ext: "html", bytes: bytes.length };
      paramDefs = inst.paramDefs;
      scene = inst.scene;
      params = inst.params;
      scope = scope ?? getMotionBlockMeta(raw.blockId)?.scope;
      pendingBlobs?.set(hash, sanitized.html);
    }
    if (raw.sourceGroupId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(raw.sourceGroupId)) {
      failOp("invalid_op", "Motion sourceGroupId is invalid.");
    }
    const assets = resolveMotionImageAssets(session, paramDefs, params, raw.assets ?? {});
    const built: MotionClip = {
      ...base,
      type: "motion",
      blockId: raw.blockId ?? null,
      source,
      revision: raw.revision ?? 1,
      params,
      paramDefs,
      assets,
      scope: scope ?? "overlay",
      ...(scene && { scene }),
      ...(raw.inMs !== undefined ? { inMs: raw.inMs } : {}),
      ...(raw.sourceDurationMs !== undefined ? { sourceDurationMs: raw.sourceDurationMs } : {}),
      ...(raw.sourcePath !== undefined ? { sourcePath: raw.sourcePath } : {}),
      ...(raw.sourceGroupId !== undefined ? { sourceGroupId: raw.sourceGroupId } : {}),
      ...(raw.beats !== undefined ? { beats: structuredClone(raw.beats) } : {}),
    };
    if (!isClipKindAllowedOnTrack(built, track.kind)) failOp("track_kind", "Motion clip requires a motion track.");
    return built;
  }
  if (raw.type === "caption") {
    const built: CaptionClip = {
      ...base,
      type: "caption",
      words: structuredClone(raw.words ?? []),
      style: raw.style ?? "pop",
      position: raw.position ?? "bottom",
      scale: raw.scale ?? 1,
      colorToken: raw.colorToken ?? "text-primary",
    };
    if (!isClipKindAllowedOnTrack(built, track.kind)) failOp("track_kind", "Caption clip requires a caption track.");
    return built;
  }
  failOp("invalid_op", "Unsupported clip type.");
}
