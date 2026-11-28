import * as v from "valibot";
import { AUDIO_EXTENSIONS } from "@exec-studio/project";
import { MAX_MEDIA_DIMENSION } from "./media-limits";

const text = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
const id = v.pipe(v.string(), v.minLength(1), v.maxLength(128));
const actor = v.pipe(
  v.string(),
  v.regex(/^(?:person|agent|system):[A-Za-z0-9_:.-]{1,128}$/),
);
const count = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4));
const finite = v.pipe(v.number(), v.finite());
const hash = v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/));
const imageExt = v.picklist(["png", "jpg", "jpeg", "webp", "gif"]);
const dimension = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(MAX_MEDIA_DIMENSION),
);
const nonNegInt = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(Number.MAX_SAFE_INTEGER),
);
const digest = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));
const assetClaim = v.strictObject({ key: digest, fingerprint: digest });
export type AssetClaim = v.InferOutput<typeof assetClaim>;
const costUsd = v.pipe(v.string(), v.regex(/^\d+(?:\.\d+)?$/));

export const mediaSettingsKind = v.picklist([
  "image",
  "music",
  "voice",
  "sfx",
  "transcribe",
]);
export type MediaSettingsKind = v.InferOutput<typeof mediaSettingsKind>;

export const generationKind = v.picklist(["image", "music", "voice", "sfx", "transcribe"]);
export type GenerationKind = v.InferOutput<typeof generationKind>;

export const paramKey = v.pipe(v.string(), v.regex(/^[a-z0-9_]{1,64}$/));
export const mediaParamScalar = v.union([
  v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  finite,
  v.boolean(),
]);
export const mediaParams = v.pipe(
  v.record(paramKey, v.optional(mediaParamScalar)),
  v.check((obj) => Object.keys(obj).length <= 32),
);

export const imageParams = v.strictObject({
  resolution: v.optional(text),
  aspect_ratio: v.optional(text),
  quality: v.optional(text),
  seed: v.optional(v.pipe(finite, v.integer())),
});

export const generationParams = v.pipe(
  mediaParams,
  v.check((obj) => {
    if (obj.seed !== undefined && !Number.isSafeInteger(obj.seed)) return false;
    if (
      obj.length_s !== undefined &&
      (typeof obj.length_s !== "number" || !Number.isInteger(obj.length_s) || obj.length_s < 1 || obj.length_s > 600)
    ) {
      return false;
    }
    if (
      obj.speed !== undefined &&
      (typeof obj.speed !== "number" || !Number.isFinite(obj.speed) || obj.speed < 0.25 || obj.speed > 4)
    ) {
      return false;
    }
    if (obj.instrumental !== undefined && typeof obj.instrumental !== "boolean") return false;
    return true;
  }),
);

export const generationPlace = v.strictObject({
  track: v.optional(id),
  start: v.optional(v.union([nonNegInt, v.literal("end")])),
});

export const generationRequest = v.pipe(
  v.strictObject({
    kind: v.optional(generationKind),
    prompt: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(4000))),
    text: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(5000))),
    count: v.optional(count, 1),
    assetOnly: v.optional(v.literal(true)),
    model: v.optional(text),
    params: v.optional(generationParams),
    refs: v.optional(v.pipe(v.array(id), v.maxLength(4))),
    reference: v.optional(id),
    mode: v.optional(v.picklist(["create", "edit"]), "create"),
    target: v.optional(id),
    near: v.optional(id),
    group: v.optional(id),
    at: v.optional(v.strictObject({ x: finite, y: finite })),
    place: v.optional(generationPlace),
    node: v.optional(id),
    clip: v.optional(id),
    language: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(32))),
    to_captions: v.optional(v.boolean()),
  }),
  v.transform(({ reference, refs, ...rest }) => {
    const mappedRefs = refs ?? (reference !== undefined ? [reference] : []);
    return {
      ...rest,
      refs: mappedRefs,
      ...(reference !== undefined ? { _hasReference: true as const } : {}),
    };
  }),
  v.check((value) => {
    const kind = value.kind ?? "image";
    const hadReference = "_hasReference" in value;
    if (value.assetOnly && (value.kind === undefined || kind === "transcribe"
      || value.count !== 1 || value.mode !== "create"
      || value.target !== undefined || value.near !== undefined || value.group !== undefined
      || value.at !== undefined || value.place !== undefined
      || (kind === "image" && value.refs.length > 0))) return false;
    if (kind === "transcribe") {
      return (
        !hadReference &&
        Boolean(value.node) !== Boolean(value.clip) &&
        value.prompt === undefined &&
        value.text === undefined &&
        value.target === undefined &&
        value.near === undefined &&
        value.group === undefined &&
        value.at === undefined &&
        value.place === undefined &&
        value.refs.length === 0
      );
    }
    if (value.node !== undefined || value.clip !== undefined || value.language !== undefined || value.to_captions !== undefined) {
      return false;
    }
    if (kind === "image") {
      return (
        !hadReference &&
        (value.params === undefined || v.safeParse(imageParams, value.params).success) &&
        typeof value.prompt === "string" &&
        value.prompt.length >= 1 &&
        value.prompt.length <= 4000 &&
        value.text === undefined &&
        value.place === undefined
      );
    }
    if (value.count !== 1 || value.mode !== "create" || value.target !== undefined) {
      return false;
    }
    if (kind === "voice") {
      return (
        typeof value.text === "string" &&
        value.text.trim().length >= 1 &&
        value.text.length <= 5000 &&
        value.prompt === undefined &&
        value.refs.length <= 3
      );
    }
    return (
      !hadReference &&
      typeof value.prompt === "string" &&
      value.prompt.trim().length >= 1 &&
      value.prompt.length <= 2000 &&
      value.text === undefined &&
      value.refs.length === 0
    );
  }, "Generation request is invalid."),
  v.transform(({ _hasReference: _drop, ...clean }) => clean),
);
export type GenerationRequest = v.InferOutput<typeof generationRequest>;

const imageGenerationOutput = v.strictObject({
  kind: v.optional(v.literal("image")),
  hash,
  ext: imageExt,
  width: dimension,
  height: dimension,
});

const audioGenerationOutput = v.strictObject({
  kind: v.literal("audio"),
  hash,
  ext: v.picklist(AUDIO_EXTENSIONS),
  durationMs: nonNegInt,
  trimOutMs: v.optional(nonNegInt),
  fadeOutMs: v.optional(nonNegInt),
  width: v.optional(v.literal(0)),
  height: v.optional(v.literal(0)),
});

export const generationOutput = v.union([
  imageGenerationOutput,
  audioGenerationOutput,
]);
export type GenerationOutput = v.InferOutput<typeof generationOutput>;

const transcribeWordOutput = v.strictObject({
  ms: nonNegInt,
  dur: v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(Number.MAX_SAFE_INTEGER)),
  text: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
});

export const transcribeCompletePayload = v.strictObject({
  language: v.optional(v.pipe(v.string(), v.maxLength(32))),
  durationMs: nonNegInt,
  words: v.pipe(v.array(transcribeWordOutput), v.maxLength(4000)),
});
export type TranscribeCompletePayload = v.InferOutput<typeof transcribeCompletePayload>;

export const generationOps = {
  "generation.begin": v.strictObject({
    projectId: id,
    generationId: id,
    request: v.optional(generationRequest),
    retryOf: v.optional(id),
    assetClaim: v.optional(assetClaim),
    actor,
    clientId: v.optional(id),
    runId: v.optional(id),
  }),
  "generation.complete": v.pipe(
    v.strictObject({
      projectId: id,
      generationId: id,
      outputs: v.optional(v.pipe(v.array(generationOutput), v.minLength(1), v.maxLength(4))),
      transcribe: v.optional(transcribeCompletePayload),
      costUsd: v.optional(costUsd),
      partial: v.optional(v.literal(true)),
    }),
    v.check((val) => Boolean(val.outputs) !== Boolean(val.transcribe)),
  ),
  "generation.fail": v.strictObject({
    projectId: id,
    generationId: id,
    code: text,
    message: text,
    costUsd: v.optional(costUsd),
    jobId: v.optional(id),
  }),
  "generation.cancel": v.strictObject({
    projectId: id,
    generationId: id,
  }),
  "generation.progress": v.strictObject({
    projectId: id,
    generationId: id,
    done: v.pipe(finite, v.integer(), v.minValue(0), v.maxValue(4)),
  }),
  "generation.asset_replay": v.strictObject({ projectId: id, assetClaim }),
  "generation.status": v.strictObject({ projectId: id, generationId: id }),
  "generation.settings": v.strictObject({
    projectId: id,
    kind: v.optional(mediaSettingsKind),
  }),
  "generation.chips": v.strictObject({
    projectId: id,
    clientId: id,
    kind: mediaSettingsKind,
    model: v.optional(v.nullable(text)),
    params: v.optional(mediaParams),
    setByPerson: v.optional(v.pipe(v.array(paramKey), v.maxLength(32))),
  }),
  "generation.retry_source": v.strictObject({ projectId: id, generationId: id }),
} as const;
