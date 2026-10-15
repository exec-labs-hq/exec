import { HostError } from "../errors";
import type { ProjectSession } from "../session";

const TEXT_KEYS = ["resolution", "aspect_ratio", "quality"] as const;
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= 256;

/**
 * Contracts 13.2: a read-only, serialized view of `project.settings.models.image` and
 * `project.settings.params.image`. It never writes the Doc, history or autosave state.
 * Absent values are omitted. Field types are those `image_settings` writes: string model
 * (1..256), string resolution / aspect_ratio / quality (1..256) and safe-integer seed.
 * A present model of the wrong type is refused rather than letting native pick a paid
 * default for it; a wrong-typed parameter is omitted and so cannot reach a provider.
 */
export function generationSettings(session: ProjectSession): {
  model?: string;
  params?: Record<string, string | number>;
} {
  const settings = session.project.settings;
  const model = (settings.get("models") as { image?: unknown } | undefined)
    ?.image;
  const saved = (settings.get("params") as { image?: unknown } | undefined)
    ?.image;
  if (model !== undefined && !isText(model))
    throw new HostError(
      "invalid_arguments",
      "Saved image settings are invalid.",
    );
  const params: Record<string, string | number> = {};
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    const record = saved as Record<string, unknown>;
    for (const key of TEXT_KEYS)
      if (isText(record[key])) params[key] = record[key] as string;
    if (Number.isSafeInteger(record.seed)) params.seed = record.seed as number;
  }
  return {
    ...(model !== undefined ? { model } : {}),
    ...(Object.keys(params).length ? { params } : {}),
  };
}
