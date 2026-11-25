import type { ProjectDoc } from "@exec-studio/sync";
export interface ImageProvenance {
  source: "generated" | "imported" | "unknown";
  model: string | null;
  resolution: string | null;
  aspectRatio: string | null;
}
const UNKNOWN: ImageProvenance = {
  source: "unknown",
  model: null,
  resolution: null,
  aspectRatio: null,
};
function outputHashes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    const hash = (entry as { hash?: unknown } | null)?.hash;
    return typeof hash === "string" ? [hash] : [];
  });
}
const text = (value: unknown) => (typeof value === "string" ? value : null);
/**
 * Provenance of the displayed hash: a finished generation that produced it, else the
 * registered media source, else unknown. Reads only; nothing is written or removed
 * (contracts 2.3: metadata is retained when the display falls back).
 */
export function imageProvenance(
  project: ProjectDoc,
  hash: string,
): ImageProvenance {
  for (const record of project.generations.values()) {
    if (record.get("state") !== "done") continue;
    if (!outputHashes(record.get("outputs")).includes(hash)) continue;
    const params = (record.get("params") ?? {}) as Record<string, unknown>;
    return {
      source: "generated",
      model: text(record.get("model")),
      resolution: text(params.resolution),
      aspectRatio: text(params.aspect_ratio),
    };
  }
  const media = project.media.get(hash);
  if (media && media.get("source") === "imported") {
    return { ...UNKNOWN, source: "imported" };
  }
  return media?.get("source") === "generated"
    ? { ...UNKNOWN, source: "generated" }
    : UNKNOWN;
}
/** `Model - 2K - 16:9`, `Imported image`, or null. `names` maps a model ref to its catalog name. */
export function provenanceLine(
  provenance: ImageProvenance,
  names?: ReadonlyMap<string, string>,
): string | null {
  if (provenance.source === "imported") return "Imported image";
  if (provenance.source !== "generated") return null;
  const ref = provenance.model;
  const model = ref ? (names?.get(ref) ?? ref.split("/").at(-1) ?? ref) : null;
  const parts = [model, provenance.resolution, provenance.aspectRatio].filter(
    (part): part is string => !!part,
  );
  return parts.length ? parts.join(" - ") : "Generated image";
}
