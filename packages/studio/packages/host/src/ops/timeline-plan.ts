import { readTimeline, timelineReferencedHashes } from "@exec-studio/project";
import { statFile } from "@exec-studio/project/files";
import {
  buildTimelinePlan,
  type PlanMediaEntry,
  type TimelinePlan,
  type Timeline,
} from "exec-video/model";
import type { ProjectSession } from "../session";

function colorToHex(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { r, g, b } = value as { r?: unknown; g?: unknown; b?: unknown };
  if (typeof r !== "number" || typeof g !== "number" || typeof b !== "number") return undefined;
  const byte = (channel: number) =>
    Math.max(0, Math.min(255, Math.round(channel * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function collectBrandColors(session: ProjectSession): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const [, variable] of session.project.variables) {
    if (variable.get("type") !== "COLOR") continue;
    const name = String(variable.get("name") ?? "").trim();
    if (!name) continue;
    const valuesByMode = variable.get("valuesByMode") as Record<string, unknown> | undefined;
    const rawValue =
      variable.get("value") ??
      (valuesByMode ? Object.values(valuesByMode)[0] : undefined);
    const hex = colorToHex(rawValue);
    if (hex) colors[name] = hex;
  }
  return colors;
}

export async function planTimelineOp(
  session: ProjectSession,
  timeline: Timeline = readTimeline(session.project.doc),
): Promise<TimelinePlan> {
  const brand = { colors: collectBrandColors(session), fonts: [] };
  const referenced = timelineReferencedHashes(timeline);
  const media: Record<string, PlanMediaEntry> = {};

  for (const [hash, record] of session.project.media) {
    if (!referenced.has(hash) && session.project.media.size > 256) continue;
    const ext = String(record.get("ext"));
    const durationMs =
      typeof record.get("durationMs") === "number"
        ? (record.get("durationMs") as number)
        : undefined;
    const w =
      typeof record.get("width") === "number" && (record.get("width") as number) > 0
        ? (record.get("width") as number)
        : undefined;
    const h =
      typeof record.get("height") === "number" && (record.get("height") as number) > 0
        ? (record.get("height") as number)
        : undefined;
    const hasAudio =
      typeof record.get("hasAudio") === "boolean"
        ? (record.get("hasAudio") as boolean)
        : undefined;
    media[hash] = {
      ext,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(w !== undefined ? { w } : {}),
      ...(h !== undefined ? { h } : {}),
      ...(hasAudio !== undefined ? { hasAudio } : {}),
      proxyReady: false,
    };
  }

  // Capture document metadata before yielding to filesystem checks for derived files.
  for (const [hash, entry] of Object.entries(media)) {
    const proxyStat =
      (await statFile(session.dir, `media/derived/${hash}/proxy-v1.mp4`, true).catch(() => undefined)) ??
      (await statFile(session.blobDir, `derived/${hash}/proxy-v1.mp4`, true).catch(() => undefined));
    entry.proxyReady = Boolean(proxyStat && proxyStat.size > 0);
  }

  return buildTimelinePlan(timeline, { brand, media });
}
