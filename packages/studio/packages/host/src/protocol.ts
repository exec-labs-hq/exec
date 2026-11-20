import * as v from "valibot";
import {
  actor,
  bytes,
  dimension,
  edit,
  ext,
  finite,
  generationRequest,
  hash,
  id,
  origin,
  point,
  rect,
  text,
} from "./schema";
import { HostError } from "./errors";
import { fontSet } from "./font-schema";
import { MAX_MEDIA_PIXELS } from "./media-limits";
import { figBase64, syncBase64 } from "./protocol-base64";
import { CLIPBOARD_BYTES } from "./ops/clipboard-limits";
import { screenshotArgs } from "./protocol-screenshot";
import { nativeTargetSchema } from "./native-target";
const object = v.record(v.string(), v.unknown());
const path = v.pipe(v.string(), v.minLength(1), v.maxLength(4096));
const [projectId, clientId, runId, generationId] = [id, id, id, id];
const base = { projectId };
const args = {
  "drawing.retire": v.strictObject({ actor }),
  "project.create": v.strictObject({
    projectDir: path,
    title: text,
    imageModel: v.optional(text),
  }),
  "project.duplicate": v.strictObject({
    projectId,
    clientId,
    projectDir: path,
    wiringDir: path,
    title: text,
    slug: v.pipe(
      v.string(),
      v.minLength(1),
      v.maxLength(256),
      v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    ),
    stageLease: v.strictObject({ token: v.pipe(v.string(), v.uuid()) }),
  }),
  "project.open": v.strictObject({
    projectDir: path,
    wiringDir: path,
    blobDir: path,
    clientId,
    actor,
    readOnly: v.optional(v.boolean(), false),
    stateVector: v.optional(syncBase64),
    nativeTarget: v.optional(nativeTargetSchema),
  }),
  "project.close": v.strictObject({ ...base, clientId }),
  "project.unload": v.strictObject({ ...base, discard: v.optional(v.boolean(), false), projectDir: v.optional(path), requireEmpty: v.optional(v.boolean(), false) }),
  "host.evict": v.strictObject({}),
  "project.list": v.strictObject({
    dirs: v.pipe(v.array(path), v.maxLength(1000)),
  }),
  "project.edit": v.strictObject({
    ...base,
    clientId,
    edit,
    stateVector: v.optional(syncBase64),
  }),
  "sync.push": v.strictObject({ ...base, clientId, update: syncBase64, origin }),
  "sync.stateVector": v.strictObject(base),
  "viewport.report": v.strictObject({
    ...base, clientId, pageId: id, rect,
    obstacles: v.optional(v.pipe(v.array(rect), v.maxLength(16)), []),
  }),
  "selection.report": v.strictObject({
    ...base,
    clientId,
    nodeIds: v.pipe(v.array(id), v.maxLength(1000)),
  }),
  "selection.read": v.strictObject(base),
  "run.begin": v.strictObject({
    ...base,
    runId,
    actor,
    pageId: v.optional(id),
  }),
  "run.end": v.strictObject({
    ...base,
    runId,
    outcome: v.picklist(["completed", "failed", "stopped"]),
  }),
  "run.undo": v.strictObject({ ...base, runId }),
  "undo.person": v.strictObject({
    ...base,
    clientId,
    stateVector: v.optional(syncBase64),
  }),
  "redo.person": v.strictObject({
    ...base,
    clientId,
    stateVector: v.optional(syncBase64),
  }),
  "tool.call": v.strictObject({
    ...base,
    tool: text,
    args: object,
    actor,
    runId: v.optional(id),
    pageId: v.optional(id),
    // The door the agent came through: a read-only door refuses a tool that writes, and the reverse.
    expect: v.optional(v.picklist(["read", "write"])),
  }),
  "tool.discover": v.strictObject({
    tool: v.picklist(["tool_catalog", "tool_schema"]), args: object,
    allowDrawing: v.optional(v.boolean()), allowDrawingWrites: v.optional(v.boolean()), allowDrawingHistory: v.optional(v.boolean()),
  }),
  "tool.batch": v.strictObject({
    ...base,
    calls: v.pipe(
      v.array(v.strictObject({ tool: text, args: object })),
      v.minLength(1),
      v.maxLength(100),
    ),
    actor,
    runId: v.optional(id), pageId: v.optional(id),
  }),
  "media.register": v.pipe(
    v.strictObject({
      ...base,
      hash,
      ext,
      mime: text,
      bytes,
      width: dimension,
      height: dimension,
      source: v.picklist(["imported", "generated"]),
    }),
    v.check(
      (value) => value.width * value.height <= MAX_MEDIA_PIXELS,
      "Canvas image dimensions are invalid.",
    ),
  ),
  "media.place": v.strictObject({
    ...base,
    clientId,
    hashes: v.pipe(v.array(hash), v.minLength(1), v.maxLength(100)),
    at: v.optional(point),
    actor,
  }),
  "media.replace": v.strictObject({
    ...base,
    clientId,
    actor,
    nodeId: id,
    fillIndex: v.pipe(finite, v.integer(), v.minValue(0), v.maxValue(99999)),
    expectedHash: hash,
    hash,
  }),
  "media.fill": v.strictObject({
    ...base,
    clientId,
    actor,
    nodeId: id,
    hash,
  }),
  "media.missing": v.strictObject(base),
  "clipboard.copy": v.strictObject({
    ...base,
    clientId,
    nodeIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(1000)),
  }),
  "clipboard.prepare": v.strictObject({
    ...base,
    clientId,
    html: v.pipe(v.string(), v.minLength(1), v.maxLength(CLIPBOARD_BYTES)),
    at: v.optional(point),
  }),
  "clipboard.commit": v.strictObject({
    ...base,
    clientId,
    actor,
    stateVector: v.optional(syncBase64),
    update: syncBase64,
    nodeIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(10000)),
  }),
  "generation.begin": v.strictObject({
    ...base,
    generationId,
    request: v.optional(generationRequest),
    retryOf: v.optional(generationId),
    actor,
    clientId: v.optional(clientId),
    runId: v.optional(runId),
  }),
  "generation.complete": v.strictObject({
    ...base,
    generationId,
    outputs: v.pipe(
      v.array(
        v.strictObject({ hash, ext, width: dimension, height: dimension }),
      ),
      v.minLength(1),
      v.maxLength(4),
    ),
    costUsd: v.optional(v.pipe(v.string(), v.regex(/^\d+(?:\.\d+)?$/))),
    partial: v.optional(v.literal(true)),
  }),
  "generation.fail": v.strictObject({
    ...base,
    generationId,
    code: text,
    message: text,
    costUsd: v.optional(v.pipe(v.string(), v.regex(/^\d+(?:\.\d+)?$/))),
  }),
  "generation.progress": v.strictObject({
    ...base,
    generationId,
    done: v.pipe(finite, v.integer(), v.minValue(0), v.maxValue(4)),
  }),
  "generation.status": v.strictObject({ ...base, generationId }),
  "generation.settings": v.strictObject(base),
  "generation.retry_source": v.strictObject({ ...base, generationId }),
  "files.changed": v.strictObject({
    ...base,
    paths: v.pipe(v.array(text), v.maxLength(1000)),
  }),
  "files.resolve": v.strictObject({
    ...base,
    choice: v.picklist(["keep_mine", "load_disk"]),
  }),
  screenshot: screenshotArgs,
  "preview.render": v.strictObject(base),
  "export.png": v.strictObject({
    ...base,
    nodeId: v.optional(id),
    pageId: v.optional(id),
    scale: v.pipe(finite, v.minValue(0.0001), v.maxValue(4)),
  }),
  "export.code": v.strictObject({
    ...base,
    nodeId: v.optional(id),
    nodeIds: v.optional(v.pipe(v.array(id), v.minLength(1), v.maxLength(1000))),
    format: v.picklist(["jsx", "tailwind"]),
    // `files`: images carry the path of their canvas file, and the reply lists them. Default: inlined.
    assets: v.optional(v.picklist(["inline", "files"])),
  }),
  "export.fig": v.strictObject({
    ...base,
    nodeIds: v.pipe(v.array(id), v.minLength(1), v.maxLength(1000)),
  }),
  "import.fig": v.strictObject({ ...base, fig: figBase64 }),
  "fonts.set": fontSet,
} as const;
export type Op = keyof typeof args;
export function parseArgs(op: string, value: unknown): Record<string, unknown> {
  if (!Object.hasOwn(args, op))
    throw new HostError("invalid_arguments", "Unknown canvas operation.");
  const result = v.safeParse(args[op as Op], value);
  if (!result.success)
    throw new HostError("invalid_arguments", "Canvas arguments are invalid.");
  const output: Record<string, unknown> = result.output;
  if (op === "project.unload" && output.discard === true && typeof output.projectDir !== "string")
    throw new HostError("invalid_arguments", "Canvas arguments are invalid.");
  return output;
}
const nonce = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(Number.MAX_SAFE_INTEGER),
);
const envelope = v.variant("t", [
  v.strictObject({
    t: v.literal("req"),
    id: nonce,
    op: text,
    args: object,
    deadlineMs: v.optional(
      v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(30000)),
      30000,
    ),
  }),
  v.strictObject({ t: v.literal("ping"), n: nonce }),
  v.strictObject({ t: v.literal("shutdown") }),
]);
export function parseEnvelope(value: unknown) {
  const result = v.safeParse(envelope, value);
  if (!result.success)
    throw new HostError("invalid_arguments", "Canvas request is invalid.");
  return result.output;
}
export const MAX_LINE_BYTES = 4 * 1024 * 1024;
