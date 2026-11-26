import { HostError } from "../errors";
import type { MediaSettingsKind } from "../generation-schema";
import type { ProjectSession } from "../session";

const IMAGE_TEXT_KEYS = ["resolution", "aspect_ratio", "quality"] as const;
const PARAM_KEY = /^[a-z0-9_]{1,64}$/;

export type SavedParamValue = string | number | boolean;

interface PersonChipState {
  model?: string | null;
  params?: Record<string, SavedParamValue>;
  setByPerson?: string[];
}

const MAX_CHIP_PROJECTS = 64;
const projectChips = new Map<
  string,
  Map<MediaSettingsKind, PersonChipState>
>();

function touchProjectChips(
  projectId: string,
  create: boolean,
): Map<MediaSettingsKind, PersonChipState> | undefined {
  const existing = projectChips.get(projectId);
  if (existing) {
    projectChips.delete(projectId);
    projectChips.set(projectId, existing);
    return existing;
  }
  if (!create) return undefined;
  if (projectChips.size >= MAX_CHIP_PROJECTS) {
    const oldest = projectChips.keys().next().value;
    if (oldest !== undefined) projectChips.delete(oldest);
  }
  const map = new Map<MediaSettingsKind, PersonChipState>();
  projectChips.set(projectId, map);
  return map;
}

const isText = (value: unknown, max = 256): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= max;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function sanitizeParams(
  kind: MediaSettingsKind,
  saved: unknown,
): Record<string, SavedParamValue> {
  const params: Record<string, SavedParamValue> = {};
  if (!isPlainObject(saved)) return params;
  if (kind === "image") {
    for (const key of IMAGE_TEXT_KEYS)
      if (isText(saved[key], 256)) params[key] = saved[key];
    if (Number.isSafeInteger(saved.seed)) params.seed = saved.seed as number;
    return params;
  }
  for (const [key, value] of Object.entries(saved)) {
    if (!PARAM_KEY.test(key) || Object.keys(params).length >= 32) continue;
    if (isText(value, 500)) params[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      params[key] = value;
    else if (typeof value === "boolean") params[key] = value;
  }
  return params;
}

/**
 * Pure read of per-kind saved settings (`project.settings.models[kind]` and
 * `project.settings.params[kind]`), migrating legacy flat `{ model, params }`
 * in-memory when `kind === "image"` without mutating `project.doc` or history.
 */
export function generationSettings(
  session: ProjectSession,
  kind: MediaSettingsKind = "image",
): {
  model?: string;
  params?: Record<string, SavedParamValue>;
  personModel?: string;
  personParams?: Record<string, SavedParamValue>;
  setByPerson?: string[];
} {
  const settings = session.project.settings;
  const rawModels = settings.get("models");
  const rawParams = settings.get("params");

  let model: unknown;
  let saved: unknown;
  if (isPlainObject(rawModels)) {
    model = rawModels[kind];
  } else if (kind === "image" && rawModels === undefined) {
    model = settings.get("model");
  }

  if (isPlainObject(rawParams)) {
    if (Object.hasOwn(rawParams, kind)) {
      saved = rawParams[kind];
    } else if (kind === "image" && rawModels === undefined) {
      saved = rawParams;
    }
  }

  if (model !== undefined && !isText(model, 256)) {
    throw new HostError(
      "invalid_arguments",
      `Saved ${kind} settings are invalid.`,
    );
  }
  const params = sanitizeParams(kind, saved);
  const chip = touchProjectChips(session.id, false)?.get(kind);
  return {
    ...(model !== undefined ? { model } : {}),
    ...(Object.keys(params).length ? { params } : {}),
    ...(chip?.model ? { personModel: chip.model } : {}),
    ...(chip?.params && Object.keys(chip.params).length
      ? { personParams: { ...chip.params } }
      : {}),
    ...(chip?.setByPerson?.length ? { setByPerson: [...chip.setByPerson] } : {}),
  };
}

export function setGenerationChips(
  session: ProjectSession,
  args: {
    clientId: string;
    kind: MediaSettingsKind;
    model?: string | null;
    params?: Record<string, unknown>;
    setByPerson?: string[];
  },
) {
  session.client(args.clientId);
  const map = touchProjectChips(session.id, true)!;
  const params = sanitizeParams(args.kind, args.params);
  const setByPerson = args.setByPerson
    ? [...new Set(args.setByPerson.filter((key) => PARAM_KEY.test(key)))]
    : undefined;
  map.set(args.kind, {
    ...(args.model ? { model: args.model } : {}),
    ...(Object.keys(params).length ? { params } : {}),
    ...(setByPerson?.length ? { setByPerson } : {}),
  });
  return {};
}
