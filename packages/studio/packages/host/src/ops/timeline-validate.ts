import * as Y from "yjs";
import { readTimeline, TIMELINE_ROOT_KEY } from "@exec-studio/project";
import type { ProjectDoc } from "@exec-studio/sync";
import {
  isValidSourceRef,
  SHA1_HEX_RE,
  validate,
  type ClipMediaKind,
  type SourceRef,
  type TimelineEditErrorCode,
  type ViolationCode,
} from "exec-video/model";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { mediaKindOf } from "./media";

const TIMELINE_SECTIONS = new Set(["settings", "trackOrder", "tracks", "clips"]);
const MAX_JSON_FIELD_LEN = 256 * 1024;

function badTimelineDoc(): never {
  throw new HostError("invalid_arguments", "Canvas changes are invalid.");
}

export function mediaByteSizes(project: ProjectDoc): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const [hash, record] of project.media) {
    const bytes = record.get("bytes");
    if (typeof bytes === "number" && Number.isFinite(bytes)) {
      sizes.set(hash, bytes);
    }
  }
  return sizes;
}

export function validateTimelineDocument(project: ProjectDoc): void {
  if (!project.doc.share.has(TIMELINE_ROOT_KEY)) return;
  const root = project.doc.getMap(TIMELINE_ROOT_KEY);
  if (root.size === 0) return;
  for (const [key, val] of root) {
    if (!TIMELINE_SECTIONS.has(key)) badTimelineDoc();
    if (key === "trackOrder") {
      if (!(val instanceof Y.Array) || val.length > 64) badTimelineDoc();
      for (const item of val.toArray()) {
        if (typeof item !== "string" || item.length > 64) badTimelineDoc();
      }
      continue;
    }
    if (!(val instanceof Y.Map)) badTimelineDoc();
    if (key === "settings") {
      if (val.size > 8) badTimelineDoc();
      continue;
    }
    const maxEntries = key === "tracks" ? 64 : 2048;
    if (val.size > maxEntries) badTimelineDoc();
    for (const [, record] of val) {
      if (!(record instanceof Y.Map) || record.size > 32) badTimelineDoc();
      for (const [field, fieldVal] of record) {
        if (["__proto__", "constructor", "prototype"].includes(field)) badTimelineDoc();
        if (typeof fieldVal === "number" && !Number.isFinite(fieldVal)) badTimelineDoc();
        if (typeof fieldVal === "string" && fieldVal.length > MAX_JSON_FIELD_LEN) badTimelineDoc();
      }
    }
  }
  let parsed;
  try {
    parsed = readTimeline(project.doc);
  } catch {
    badTimelineDoc();
  }
  const violations = validate(parsed, { blobBytes: mediaByteSizes(project) });
  if (violations.length > 0) badTimelineDoc();
}

export function violationToEditErrorCode(code: ViolationCode): TimelineEditErrorCode {
  if (code === "overlap") return "overlap";
  if (code === "kind") return "track_kind";
  if (code === "limits" || code === "layers") return "limit";
  return "violation";
}

export interface ResolvedMediaSource {
  mediaKind: ClipMediaKind;
  src: SourceRef;
}

function optionalFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function resolveNodeMediaSource(
  session: ProjectSession,
  nodeId: string,
): { ok: true; value: ResolvedMediaSource } | { ok: false; code: TimelineEditErrorCode; message: string } {
  const node = session.editor.graph.getNode(nodeId);
  if (!node) {
    return { ok: false, code: "not_found", message: `Canvas node "${nodeId}" was not found.` };
  }
  if (node.media) {
    if (node.media.pending || !node.media.hash || !node.media.ext) {
      return {
        ok: false,
        code: "invalid_op",
        message: `Canvas node "${nodeId}" is still generating media.`,
      };
    }
    const record = session.project.media.get(node.media.hash);
    if (!record) {
      return { ok: false, code: "not_found", message: `Media "${node.media.hash}" is not registered.` };
    }
    const kind = node.media.kind;
    const durationMs = node.media.durationMs ?? optionalFinite(record.get("durationMs"));
    const fps = node.media.fps ?? optionalFinite(record.get("fps"));
    const hasAudio =
      node.media.hasAudio ??
      (typeof record.get("hasAudio") === "boolean" ? (record.get("hasAudio") as boolean) : undefined);
    return {
      ok: true,
      value: {
        mediaKind: kind,
        src: {
          hash: node.media.hash,
          ext: node.media.ext,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(kind !== "audio" ? { w: node.media.width, h: node.media.height } : {}),
          ...(fps !== undefined ? { fps } : {}),
          ...(hasAudio !== undefined ? { hasAudio } : {}),
          node: nodeId,
        },
      },
    };
  }
  const imageFill = node.fills.find((fill) => fill.type === "IMAGE" && Boolean(fill.imageHash));
  if (imageFill?.imageHash) {
    const record = session.project.media.get(imageFill.imageHash);
    if (!record || mediaKindOf(record) !== "image") {
      return { ok: false, code: "not_found", message: `Canvas image for node "${nodeId}" is missing.` };
    }
    const w = optionalFinite(record.get("width"));
    const h = optionalFinite(record.get("height"));
    return {
      ok: true,
      value: {
        mediaKind: "image",
        src: {
          hash: imageFill.imageHash,
          ext: String(record.get("ext")),
          ...(w !== undefined ? { w } : {}),
          ...(h !== undefined ? { h } : {}),
          node: nodeId,
        },
      },
    };
  }
  return { ok: false, code: "invalid_op", message: `Canvas node "${nodeId}" has no media or image fill.` };
}

export function resolveDirectMediaSource(
  session: ProjectSession,
  raw: SourceRef,
): { ok: true; value: ResolvedMediaSource } | { ok: false; code: TimelineEditErrorCode; message: string } {
  if (!isValidSourceRef(raw) || !SHA1_HEX_RE.test(raw.hash)) {
    return { ok: false, code: "invalid_op", message: "Media source hash or extension is invalid." };
  }
  const record = session.project.media.get(raw.hash);
  if (!record) {
    return { ok: false, code: "not_found", message: `Media "${raw.hash}" is not registered in this project.` };
  }
  const kind = mediaKindOf(record);
  const ext = String(record.get("ext"));
  const durationMs = raw.durationMs ?? optionalFinite(record.get("durationMs"));
  const w = raw.w ?? optionalFinite(record.get("width"));
  const h = raw.h ?? optionalFinite(record.get("height"));
  const fps = raw.fps ?? optionalFinite(record.get("fps"));
  const hasAudio =
    raw.hasAudio ??
    (typeof record.get("hasAudio") === "boolean" ? (record.get("hasAudio") as boolean) : undefined);
  return {
    ok: true,
    value: {
      mediaKind: kind,
      src: {
        hash: raw.hash,
        ext,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(kind !== "audio" && w !== undefined && w > 0 ? { w } : {}),
        ...(kind !== "audio" && h !== undefined && h > 0 ? { h } : {}),
        ...(fps !== undefined ? { fps } : {}),
        ...(hasAudio !== undefined ? { hasAudio } : {}),
        ...(raw.node ? { node: raw.node } : {}),
      },
    },
  };
}
