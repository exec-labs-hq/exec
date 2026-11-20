import { applyTimelineState, ensureTimelineRoot } from "@exec-studio/project";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import * as videoBlocks from "exec-video/blocks";
import * as videoLint from "exec-video/lint";
import type { Fps, ParamDef, ParamType, ParamValue, Timeline } from "exec-video/model";
import * as videoMotion from "exec-video/motion";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";

export const MAX_MOTION_HTML_BYTES = 131_072;
export const MAX_MOTION_WIRE_HTML_BYTES = 262_144;

export interface MotionFinding {
  level: "error" | "warn";
  code: string;
  line?: number;
  message: string;
  fix?: string;
}

interface MotionModuleShape {
  sanitizeMotionHtml?: (html: string) => { ok: boolean; html: string; problems?: MotionFinding[]; findings?: MotionFinding[] };
  inferParamDefs?: (html: string, explicitDefs?: readonly ParamDef[]) => ParamDef[];
  validateMotionParams?: (
    defs: readonly ParamDef[],
    values?: Readonly<Record<string, unknown>>,
  ) => { ok: boolean; params: Record<string, ParamValue>; problems?: MotionFinding[]; findings?: MotionFinding[] };
}

interface LintModuleShape {
  lintMotionFragment?: (
    html: string,
    ctx?: { paramDefs?: readonly ParamDef[]; durationSec?: number; fps?: number; maxBytes?: number },
  ) => MotionFinding[];
}

interface BlocksModuleShape {
  getBlock?: (id: string) => { id: string; scope: "full" | "overlay"; defaultMs: number } | undefined;
  instantiate?: (
    id: string,
    params: Record<string, ParamValue>,
    opts: { width: number; height: number; brand?: videoBlocks.BlockBrand; frameHtml?: string },
  ) => { html: string; paramDefs: ParamDef[]; params: Record<string, ParamValue> };
}

const motionMod = videoMotion as unknown as MotionModuleShape;
const lintMod = videoLint as unknown as LintModuleShape;
const blocksMod = videoBlocks as unknown as BlocksModuleShape;

function humanLabel(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return spaced ? `${spaced[0]!.toUpperCase()}${spaced.slice(1)}` : key;
}

function inferTypeFromFallback(raw: unknown): { type: ParamType; default: ParamValue } {
  if (typeof raw === "number" && Number.isFinite(raw)) return { type: "number", default: raw };
  if (typeof raw === "boolean") return { type: "bool", default: raw };
  const text = typeof raw === "string" ? raw : "";
  if (/^(?:#[0-9a-fA-F]{3,8}|var\(--)/.test(text.trim())) return { type: "color", default: text };
  return { type: "text", default: text };
}

export function sanitizeMotionHtml(html: string): { ok: boolean; html: string; findings: MotionFinding[] } {
  if (typeof motionMod.sanitizeMotionHtml === "function") {
    const res = motionMod.sanitizeMotionHtml(html);
    const findings = res.findings ?? res.problems ?? [];
    return { ok: res.ok, html: res.html, findings };
  }
  const findings: MotionFinding[] = [];
  if (Buffer.byteLength(html, "utf8") > MAX_MOTION_HTML_BYTES) {
    findings.push({
      level: "error",
      code: "exec_size",
      message: "Motion fragment exceeds 128 KiB.",
      fix: "Shorten markup, inline data, or styles so the fragment stays within 128 KiB.",
    });
  }
  const rules: Array<[RegExp, string, string, string]> = [
    [/<(?:iframe|object|embed|form|base)\b/i, "exec_forbidden_element", "Forbidden element in motion fragment.", "Remove iframe, object, embed, form, and base elements."],
    [/\bon[a-z]+\s*=/i, "exec_inline_handler", "Inline event attributes are not allowed.", "Remove inline on* handlers and drive motion with GSAP timelines."],
    [/javascript\s*:/i, "exec_javascript_url", "javascript: URLs are not allowed.", "Remove javascript: URLs."],
    [/@import\s+url\s*\(/i, "exec_no_network", "@import url(...) is not allowed.", "Inline rules inside <style> and use local or brand fonts."],
    [/<link\b[^>]*\bhref\s*=/i, "exec_no_network", "External <link> stylesheets are not allowed.", "Move styles into an inline <style> block."],
    [/\b(?:fetch|XMLHttpRequest|WebSocket)\b|\bimport\s*\(/, "exec_no_network", "Network APIs and dynamic import() are not allowed.", "Remove network calls and pass assets through declared parameters."],
  ];
  for (const [re, code, message, fix] of rules) {
    if (re.test(html)) findings.push({ level: "error", code, message, fix });
  }
  return { ok: !findings.some((f) => f.level === "error"), html, findings };
}

export function inferParamDefs(html: string, explicitDefs?: readonly ParamDef[]): ParamDef[] {
  if (typeof motionMod.inferParamDefs === "function") {
    return motionMod.inferParamDefs(html, explicitDefs);
  }
  if (explicitDefs && explicitDefs.length > 0) return explicitDefs.map((d) => structuredClone(d));
  const out: ParamDef[] = [];
  const seen = new Set<string>();
  const paramCallRe = /ExecKit\.param\(\s*(['"])([a-zA-Z_][a-zA-Z0-9_-]*)\1(?:\s*,\s*([^)]+?))?\s*\)/g;
  for (const match of html.matchAll(paramCallRe)) {
    const key = match[2]!;
    if (seen.has(key)) continue;
    seen.add(key);
    const rawArg = match[3]?.trim();
    let parsedFallback: unknown = "";
    if (rawArg) {
      if ((rawArg.startsWith("'") && rawArg.endsWith("'")) || (rawArg.startsWith('"') && rawArg.endsWith('"'))) {
        parsedFallback = rawArg.slice(1, -1);
      } else if (rawArg === "true" || rawArg === "false") {
        parsedFallback = rawArg === "true";
      } else if (!Number.isNaN(Number(rawArg))) {
        parsedFallback = Number(rawArg);
      }
    }
    const inferred = inferTypeFromFallback(parsedFallback);
    out.push({ key, type: inferred.type, label: humanLabel(key), default: inferred.default });
  }
  return out;
}

export function validateMotionParams(
  defs: readonly ParamDef[],
  values?: Readonly<Record<string, unknown>>,
): { ok: boolean; params: Record<string, ParamValue>; findings: MotionFinding[] } {
  if (typeof motionMod.validateMotionParams === "function") {
    const res = motionMod.validateMotionParams(defs, values);
    return { ok: res.ok, params: res.params, findings: res.findings ?? res.problems ?? [] };
  }
  const findings: MotionFinding[] = [];
  const byKey = new Map<string, ParamDef>();
  const params: Record<string, ParamValue> = {};
  for (const def of defs) {
    if (byKey.has(def.key)) {
      findings.push({ level: "error", code: "motion_params", message: `Duplicate parameter key "${def.key}".` });
      continue;
    }
    byKey.set(def.key, def);
    params[def.key] = def.default;
  }
  for (const [key, val] of Object.entries(values ?? {})) {
    const def = byKey.get(key);
    if (!def) {
      findings.push({ level: "error", code: "exec_param_undeclared", message: `Parameter "${key}" is not declared in paramDefs.` });
      continue;
    }
    if (def.type === "number") {
      if (typeof val !== "number" || !Number.isFinite(val) || (def.min !== undefined && val < def.min) || (def.max !== undefined && val > def.max)) {
        findings.push({ level: "error", code: "motion_params", message: `Parameter "${key}" must be a valid number within bounds.` });
        continue;
      }
      params[key] = val;
    } else if (def.type === "bool") {
      if (typeof val !== "boolean") {
        findings.push({ level: "error", code: "motion_params", message: `Parameter "${key}" must be a boolean.` });
        continue;
      }
      params[key] = val;
    } else {
      if (typeof val !== "string" || (def.type === "enum" && def.options && !def.options.includes(val))) {
        findings.push({ level: "error", code: "motion_params", message: `Parameter "${key}" has an invalid string or option value.` });
        continue;
      }
      params[key] = val;
    }
  }
  return { ok: !findings.some((f) => f.level === "error"), params, findings };
}

export function lintMotionFragment(
  html: string,
  ctx: { paramDefs: readonly ParamDef[]; durationSec: number; fps: Fps },
): MotionFinding[] {
  if (typeof lintMod.lintMotionFragment === "function") {
    return lintMod.lintMotionFragment(html, ctx);
  }
  const findings: MotionFinding[] = [];
  if (/\b(?:backdrop-filter|-webkit-backdrop-filter|mix-blend-mode)\s*:|<(?:video|audio)\b|\bgetContext\(\s*['"]webgl|navigator\.gpu\b/i.test(html)) {
    findings.push({
      level: "error",
      code: "exec_webkit_unsupported",
      message: "Fragment uses backdrop-filter, mix-blend-mode, media elements, WebGL, or WebGPU.",
      fix: "Use standard 2D CSS/SVG opacity and transforms so preview and WebKit export match.",
    });
  }
  if (/\b(?:Date\.now|performance\.now|Math\.random|setTimeout|setInterval|requestAnimationFrame)\b/.test(html)) {
    findings.push({
      level: "error",
      code: "exec_nondeterministic",
      message: "Fragment uses wall-clock time, timers, or unseeded Math.random.",
      fix: "Drive motion from the paused GSAP timeline and use ExecKit.rng(seed).",
    });
  }
  if (!/__timelines\s*\[\s*(['"])\$ID\1\s*\]/.test(html)) {
    findings.push({
      level: "error",
      code: "exec_timeline_missing",
      message: "Fragment does not register a paused GSAP timeline on window.__timelines[\"$ID\"].",
      fix: "Assign const tl = gsap.timeline({ paused: true }); window.__timelines[\"$ID\"] = tl;",
    });
  }
  const declared = new Set(ctx.paramDefs.map((d) => d.key));
  const used = new Set<string>();
  for (const m of html.matchAll(/ExecKit\.param\(\s*(['"])([a-zA-Z_][a-zA-Z0-9_-]*)\1/g)) {
    const key = m[2]!;
    used.add(key);
    if (!declared.has(key)) {
      findings.push({ level: "error", code: "exec_param_undeclared", message: `ExecKit.param("${key}") is not declared in paramDefs.` });
    }
  }
  for (const def of ctx.paramDefs) {
    const cssVarRe = new RegExp(`--p-${def.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (!used.has(def.key) && !cssVarRe.test(html)) {
      findings.push({ level: "warn", code: "exec_param_unused", message: `Declared parameter "${def.key}" is never read.` });
    }
  }
  return findings;
}

export function getMotionBlockMeta(blockId: string): { id: string; scope: "full" | "overlay"; defaultMs: number } | undefined {
  return typeof blocksMod.getBlock === "function" ? blocksMod.getBlock(blockId) : undefined;
}

export function instantiateMotionBlock(
  blockId: string,
  params: Record<string, ParamValue>,
  opts: { width: number; height: number; brand?: videoBlocks.BlockBrand; frameHtml?: string },
): { html: string; paramDefs: ParamDef[]; params: Record<string, ParamValue> } {
  if (typeof blocksMod.instantiate === "function") {
    try {
      return blocksMod.instantiate(blockId, params, opts);
    } catch {
      throw new HostError("not_found", `Motion block "${blockId}" was not found.`);
    }
  }
  throw new HostError("not_found", `Motion block "${blockId}" was not found.`);
}

export function commitTimelineOrigin(
  session: ProjectSession,
  args: { actor: string; runId?: string; clientId?: string; label: string },
  nextTimeline: Timeline,
): void {
  let origin: Origin;
  if (args.actor.startsWith("person:")) {
    if (!args.clientId || args.runId) throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    const person = session.person(args.clientId, args.actor);
    origin = createOrigin({ actor: person.actor, clientId: person.clientId, label: args.label });
  } else if (args.actor.startsWith("agent:")) {
    if (args.clientId) throw new HostError("invalid_arguments", "Timeline actor is invalid.");
    if (args.runId) {
      const run = session.runs.get(args.runId);
      if (!run || run.actor !== args.actor || run.phase !== "running") {
        throw new HostError("busy", "This canvas run is not active.");
      }
    }
    origin = createOrigin({ actor: args.actor, runId: args.runId, label: args.label });
  } else {
    throw new HostError("invalid_arguments", "Timeline actor is invalid.");
  }

  ensureTimelineRoot(session.project.doc);
  const apply = () => transact(session.project, origin, () => applyTimelineState(session.project.doc, nextTimeline));
  if (args.clientId) {
    session.personHistory.boundary(args.clientId, apply);
  } else {
    const manager = session.history.forActor(args.actor, { runId: args.runId });
    manager.stopCapturing();
    try {
      apply();
    } finally {
      manager.stopCapturing();
    }
  }
}
