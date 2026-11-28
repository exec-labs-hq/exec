import { vectorElement } from "@exec-studio/core/io/formats/html/vectors";
import {
  sceneNodeToDesignDocument,
  serializeHTML,
  type DesignDocument,
  type DesignElement,
  type DesignNode,
} from "@exec-studio/dom-css/export";
import { writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import { screenshot } from "@exec-studio/tools";
import {
  validateUiDemoSteps,
  type BlockBrand,
} from "exec-video/blocks";
import {
  SHA1_HEX_RE,
  type ParamDef,
  type ParamValue,
  type SourceRef,
} from "exec-video/model";
import * as Y from "yjs";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { loadMedia } from "./media";
import { sanitizeMotionHtml, type MotionFinding } from "./motion-contract";
import {
  resolveDirectMediaSource,
  resolveNodeMediaSource,
} from "./timeline-validate";

const MAX_FRAME_MARKUP_BYTES = 30 * 1024;
const BUILTIN_FALLBACK_NAMES = ["Email", "CTA", "Metric"] as const;
const UNSUPPORTED_WEBKIT_STYLE_KEYS = [
  "backdrop-filter",
  "-webkit-backdrop-filter",
  "mix-blend-mode",
] as const;

function colorRecordToHex(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { r, g, b } = value as { r?: unknown; g?: unknown; b?: unknown };
  if (typeof r !== "number" || typeof g !== "number" || typeof b !== "number") return undefined;
  const byte = (c: number) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

export function collectProjectBrand(session: ProjectSession): BlockBrand {
  const colors: Record<string, string> = {};
  let fontFamily: string | undefined;
  for (const [, variable] of session.project.variables) {
    const type = variable.get("type");
    const name = String(variable.get("name") ?? "").trim();
    if (!name) continue;
    const valuesByMode = variable.get("valuesByMode") as Record<string, unknown> | undefined;
    const rawValue = variable.get("value") ?? (valuesByMode ? Object.values(valuesByMode)[0] : undefined);
    if (type === "COLOR") {
      const hex = colorRecordToHex(rawValue);
      if (hex) colors[name] = hex;
    } else if (type === "STRING" && !fontFamily && /font/i.test(name) && typeof rawValue === "string" && rawValue.trim()) {
      fontFamily = rawValue.trim();
    }
  }
  if (!fontFamily) {
    for (const node of session.editor.graph.nodes.values()) {
      if (node.type === "TEXT" && typeof node.fontFamily === "string" && node.fontFamily.trim()) {
        fontFamily = node.fontFamily.trim();
        break;
      }
    }
  }
  return {
    ...(Object.keys(colors).length > 0 ? { colors } : {}),
    ...(fontFamily ? { fontFamily } : {}),
  };
}

function decorateAndScrubDesignNode(
  node: DesignNode,
  availableNames: string[],
  seenNames: Set<string>,
  isRoot: boolean,
): void {
  if (node.type === "text") return;
  const el: DesignElement = node;
  const rawName = el.sourceSceneNode?.name?.trim();
  if (rawName && rawName !== el.sourceSceneNode?.type) {
    el.attrs["data-name"] = rawName;
    if (!seenNames.has(rawName)) {
      seenNames.add(rawName);
      availableNames.push(rawName);
    }
  }
  if (typeof el.attrs.src === "string" && /^(?:https?:)?\/\//i.test(el.attrs.src.trim())) {
    delete el.attrs.src;
  }
  if (el.inlineStyle) {
    for (const key of UNSUPPORTED_WEBKIT_STYLE_KEYS) {
      delete el.inlineStyle[key];
    }
    const bgImg = el.inlineStyle["background-image"];
    if (typeof bgImg === "string" && /(?:https?:)?\/\//i.test(bgImg)) {
      delete el.inlineStyle["background-image"];
    }
    if (isRoot) {
      el.inlineStyle.position = "relative";
      el.inlineStyle.left = "0px";
      el.inlineStyle.top = "0px";
      el.inlineStyle.width = "100%";
      el.inlineStyle.height = "100%";
      el.inlineStyle.overflow = "hidden";
    }
  }
  for (const child of el.children) {
    decorateAndScrubDesignNode(child, availableNames, seenNames, false);
  }
}

const FONT_ASSET_URL_RE = /\burl\(\s*(?:["']?)assets\/([0-9a-f]{40})\.woff2(?:["']?)\s*\)/gi;
const RESERVED_KEYS: Readonly<Record<string, boolean>> = { ['__proto__']: true, constructor: true, prototype: true };

export function resolveMotionImageAssets(
  session: ProjectSession,
  paramDefs: readonly ParamDef[],
  params: Readonly<Record<string, ParamValue>>,
  existingAssets: Readonly<Record<string, SourceRef>> = {},
  sanitizedHtml?: string,
  extraAllowedAssetKeys?: ReadonlySet<string>,
): Record<string, SourceRef> {
  const nextAssets: Record<string, SourceRef> = Object.create(null) as Record<string, SourceRef>;
  const allowedKeys = new Set(paramDefs.filter((d) => d.type === "image" && !Object.hasOwn(RESERVED_KEYS, d.key)).map((d) => d.key));
  for (const [k, v] of Object.entries(existingAssets)) {
    const keepBlob = Boolean(v && (v.ext === "woff2" || v.ext === "glb") && SHA1_HEX_RE.test(v.hash));
    if (!Object.hasOwn(RESERVED_KEYS, k) && (allowedKeys.has(k) || extraAllowedAssetKeys?.has(k) || keepBlob)) {
      nextAssets[k] = structuredClone(v);
    }
  }
  for (const def of paramDefs) {
    if (def.type !== "image" || Object.hasOwn(RESERVED_KEYS, def.key)) continue;
    const raw = String(params[def.key] ?? "").trim();
    if (!raw) { if (!extraAllowedAssetKeys?.has(def.key)) delete nextAssets[def.key]; continue; }
    if (session.editor.graph.getNode(raw)) {
      const resolved = resolveNodeMediaSource(session, raw);
      if (resolved.ok && resolved.value.mediaKind === "image") nextAssets[def.key] = resolved.value.src;
      continue;
    }
    if (SHA1_HEX_RE.test(raw) && session.project.media.has(raw)) {
      const ext = String(session.project.media.get(raw)!.get("ext") ?? "png");
      const resolved = resolveDirectMediaSource(session, { hash: raw, ext });
      if (resolved.ok && resolved.value.mediaKind === "image") nextAssets[def.key] = resolved.value.src;
    }
  }
  if (sanitizedHtml) {
    let m: RegExpExecArray | null;
    FONT_ASSET_URL_RE.lastIndex = 0;
    while ((m = FONT_ASSET_URL_RE.exec(sanitizedHtml)) !== null) {
      const hash = (m[1] ?? "").toLowerCase();
      if (SHA1_HEX_RE.test(hash)) nextAssets[`font_${hash.slice(0, 12)}`] = { hash, ext: "woff2" };
    }
  }
  return { ...nextAssets };
}

export interface PreparedUiDemo {
  ok: boolean;
  findings: MotionFinding[];
  frameHtml?: string;
  frameAsset?: SourceRef;
  normalizedSteps?: string;
  /** Content-addressed blob writes. Safe to run early; nothing references them until publish. */
  writeBlobs?: () => Promise<void>;
  /** Registers derived media records. Synchronous, so it can share one step with the timeline commit. */
  publish?: () => void;
}

export async function prepareUiDemoWrite(
  session: ProjectSession,
  params: Readonly<Record<string, unknown>>,
  durationSec: number,
): Promise<PreparedUiDemo> {
  const frameRef = typeof params.frame === "string" ? params.frame.trim() : "";
  const rawSteps = params.steps ?? "[]";

  if (!frameRef) {
    const check = validateUiDemoSteps(rawSteps, { availableNames: BUILTIN_FALLBACK_NAMES, durationSec });
    return {
      ok: check.ok,
      findings: check.findings,
      ...(check.ok ? { normalizedSteps: JSON.stringify(check.steps) } : {}),
    };
  }

  const node = session.editor.graph.getNode(frameRef);
  if (!node) {
    if (SHA1_HEX_RE.test(frameRef) && session.project.media.has(frameRef)) {
      const ext = String(session.project.media.get(frameRef)!.get("ext") ?? "png");
      const direct = resolveDirectMediaSource(session, { hash: frameRef, ext });
      if (!direct.ok || direct.value.mediaKind !== "image") {
        throw new HostError("invalid_arguments", `Media "${frameRef}" is not a valid image asset.`);
      }
      const check = validateUiDemoSteps(rawSteps, { durationSec });
      return {
        ok: check.ok,
        findings: check.findings,
        frameAsset: direct.value.src,
        ...(check.ok ? { normalizedSteps: JSON.stringify(check.steps) } : {}),
      };
    }
    throw new HostError("not_found", `Canvas frame "${frameRef}" was not found.`);
  }

  const isLeafImage =
    Boolean(node.media) ||
    (node.childIds.length === 0 && node.fills.some((f) => f.type === "IMAGE" && Boolean(f.imageHash)));
  if (isLeafImage) {
    const resolved = resolveNodeMediaSource(session, frameRef);
    if (!resolved.ok || resolved.value.mediaKind !== "image") {
      throw new HostError("invalid_arguments", `Canvas node "${frameRef}" is not an image.`);
    }
    const check = validateUiDemoSteps(rawSteps, { durationSec });
    return {
      ok: check.ok,
      findings: check.findings,
      frameAsset: resolved.value.src,
      ...(check.ok ? { normalizedSteps: JSON.stringify(check.steps) } : {}),
    };
  }

  await loadMedia(session);
  session.assertLive();

  const doc: DesignDocument = sceneNodeToDesignDocument(session.editor.graph, frameRef, {
    includeSourceIds: false,
    tokens: false,
    vectorElement,
  });
  const availableNames: string[] = [];
  const seenNames = new Set<string>();
  for (const child of doc.children) {
    decorateAndScrubDesignNode(child, availableNames, seenNames, true);
  }
  const exportedHtml = serializeHTML(doc, { style: "inline" });
  const byteLen = Buffer.byteLength(exportedHtml, "utf8");
  const probe = `<template><div id="root" data-composition-id="$ID">${exportedHtml}</div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>`;
  const probeClean = exportedHtml.length > 0 && byteLen <= MAX_FRAME_MARKUP_BYTES && sanitizeMotionHtml(probe).ok;

  if (probeClean) {
    const check = validateUiDemoSteps(rawSteps, { availableNames, durationSec });
    if (!check.ok) return { ok: false, findings: check.findings };
    const markupBytes = Buffer.from(exportedHtml, "utf8");
    const markupHash = computeImageHash(markupBytes);
    return {
      ok: true,
      findings: check.findings,
      frameHtml: exportedHtml,
      normalizedSteps: JSON.stringify(check.steps),
      writeBlobs: async () => {
        await writeOnce(session.dir, `media/${markupHash.slice(0, 2)}/${markupHash}.html`, exportedHtml);
      },
    };
  }

  // Fallback: rasterize complex/oversize frame to PNG image asset
  const check = validateUiDemoSteps(rawSteps, { durationSec });
  if (!check.ok) return { ok: false, findings: check.findings };
  const shot = await screenshot(session.editor.graph, { nodeId: frameRef, maxSide: 1280 });
  const pngBytes = Buffer.from(shot.png, "base64");
  const pngHash = computeImageHash(pngBytes);
  const frameAsset: SourceRef = { hash: pngHash, ext: "png", w: shot.width, h: shot.height, node: frameRef };
  return {
    ok: true,
    findings: check.findings,
    frameAsset,
    normalizedSteps: JSON.stringify(check.steps),
    writeBlobs: async () => {
      await writeOnce(session.dir, `media/${pngHash.slice(0, 2)}/${pngHash}.png`, pngBytes);
    },
    publish: () => {
      if (!session.project.media.has(pngHash)) {
        session.project.doc.transact(() => {
          const rec = new Y.Map<unknown>();
          rec.set("ext", "png");
          rec.set("mime", "image/png");
          rec.set("bytes", pngBytes.length);
          rec.set("width", shot.width);
          rec.set("height", shot.height);
          rec.set("source", "derived");
          session.project.media.set(pngHash, rec);
        });
      }
    },
  };
}
