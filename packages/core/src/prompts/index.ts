/**
 * Prompt management for the core package.
 *
 * The canonical prompt contracts live in the repo-root `prompts/` workspace so
 * every Exec surface can share the same role and policy language. This adapter
 * keeps `packages/core` build-safe by centralizing all prompt rendering in one
 * adapter. Prompt wording lives in root `prompts/`; this file owns only typed
 * inputs, template lookup, and placeholder rendering.
 */

import { existsSync, readFileSync } from 'node:fs';
import { arch, platform, release, type } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Verbosity } from '../config.js';
import { LIVE_HOST_INTENTS, type LiveHostConversationState } from '../live/intent.js';
import type {
  BackgroundWorkerPromptContext,
  BackgroundWorkerTaskEvent,
  BackgroundWorkerTaskSpec,
  SpeechFormatPurpose,
} from '../workers/task.js';

/** Minimal skill metadata needed by the brain-worker prompt. */
export interface PromptSkillMeta {
  name: string;
  description: string;
}

/** Inputs for the main coding-agent system prompt. */
export interface BrainWorkerPromptInput {
  cwd: string;
  skills?: readonly PromptSkillMeta[];
}

/** Inputs for a confirmation prompt shown or spoken before risky work. */
export interface PermissionPromptInput {
  toolName: string;
  irreversible?: boolean;
}

/** Inputs for the model-authored Live Host speech/control runtime. */
export interface LiveHostRuntimePromptInput {
  utterance?: string;
  state: LiveHostConversationState;
  inputKind: 'user_utterance' | 'worker_event' | 'permission_request' | 'quick_action_result';
  event?: Record<string, unknown>;
  cwd?: string;
}

/** Inputs for launching or modifying a deep background worker task. */
export interface BackgroundWorkerTaskPromptInput {
  task: BackgroundWorkerTaskSpec;
  context: BackgroundWorkerPromptContext;
}

/** Inputs for converting a structured event into a TTS-safe spoken line. */
export interface SpeechFormatPromptInput {
  purpose: SpeechFormatPurpose;
  event: BackgroundWorkerTaskEvent | Record<string, unknown>;
  maxWords?: number;
}

/** Memory hit shape used only for bounded prompt formatting. */
export interface PromptMemoryHit {
  id: string;
  kind: string;
  text: string;
  summary?: string;
}

const MAX_CONTEXT_BLOCK_CHARS = 1600;
const MAX_SNIPPET_CHARS = 240;

const ROOT_PROMPTS_DIR = findRootPromptsDir();
const VERBOSITY_GUIDE = readVerbosityGuide();

/** Main system prompt for the flagship coding worker. */
export function buildBrainWorkerSystemPrompt(input: BrainWorkerPromptInput): string {
  return renderTemplate(template('roles/brain-worker.md'), {
    cwd: input.cwd,
    runtime_context: buildRuntimeContext(input.cwd),
    skill_catalog: buildSkillCatalog(input.skills ?? []),
  }).trimEnd();
}

/** System prompt for prompt-based progress narration. */
export const NARRATION_SYSTEM_PROMPT = template('roles/narration-system.md');

/** System prompt for model-authored Live Host speech/control frames. */
export const LIVE_HOST_RUNTIME_SYSTEM_PROMPT = template('roles/live-host-runtime.md');

/** System prompt for converting dense state into spoken TTS lines. */
export const SPEECH_FORMATTER_SYSTEM_PROMPT = template('roles/speech-formatter.md');

/** System prompt for model-based conversation compaction. */
export const COMPACTION_SYSTEM_PROMPT = template('roles/compaction.md');

/** User prompt for one Live Host runtime speech/control decision. */
export function buildLiveHostRuntimePrompt(input: LiveHostRuntimePromptInput): string {
  return renderTemplate(
    template('roles/live-host-runtime-user.md'),
    {
      runtime_context: buildRuntimeContext(input.cwd),
      intent_list: LIVE_HOST_INTENTS.map((intent) => `- ${intent}`).join('\n'),
      state_json: stableJson(input.state),
      input_kind: input.inputKind,
      utterance_json: JSON.stringify(input.utterance ?? ''),
      event_json: stableJson(input.event ?? {}),
    },
  ).trimEnd();
}

/** Prompt for launching or updating a deep background worker task. */
export function buildBackgroundWorkerTaskPrompt(input: BackgroundWorkerTaskPromptInput): string {
  return renderTemplate(
    template('roles/background-worker-task.md'),
    {
      task_json: stableJson(input.task),
      context_json: stableJson(input.context),
    },
  ).trimEnd();
}

/** User prompt for turning structured state into one TTS-safe spoken line. */
export function buildSpeechFormatPrompt(input: SpeechFormatPromptInput): string {
  return renderTemplate(
    template('roles/speech-format-user.md'),
    {
      purpose: input.purpose,
      event_json: stableJson(input.event),
      max_words: String(input.maxWords ?? 16),
    },
  ).trimEnd();
}

/** User prompt for a single narration step. */
export function buildNarrationUserPrompt(
  stepText: string,
  priorNarration: readonly string[],
  verbosity: Verbosity,
): string {
  const guide = VERBOSITY_GUIDE[verbosity] ?? VERBOSITY_GUIDE.standard;
  const prior =
    priorNarration
      .slice(-5)
      .map((p) => `- ${p}`)
      .join('\n') || '(none yet)';
  return renderTemplate(template('fragments/narration-user.md'), {
    verbosity,
    verbosity_guide: guide,
    prior_narration: prior,
    step_text: stepText,
  });
}

/** Confirmation wording used by approval hooks and voice permission prompts. */
export function buildPermissionPrompt(input: PermissionPromptInput): string {
  const path = input.irreversible
    ? 'fragments/permission-irreversible.md'
    : 'fragments/permission-standard.md';
  return renderTemplate(template(path), { tool_name: input.toolName });
}

/** Bounded memory block appended to a model prompt. */
export function formatMemoryContextBlock(hits: readonly PromptMemoryHit[]): string {
  const lines: string[] = [template('fragments/memory-context-header.md')];
  let budget = MAX_CONTEXT_BLOCK_CHARS - lines[0].length;
  for (const hit of hits) {
    const snippet = clip(hit.summary || hit.text, MAX_SNIPPET_CHARS);
    const line = renderTemplate(template('fragments/memory-context-line.md'), {
      kind: hit.kind,
      snippet,
    });
    if (line.length > budget) break;
    lines.push(line);
    budget -= line.length;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function buildSkillCatalog(skills: readonly PromptSkillMeta[]): string {
  if (skills.length === 0) return '';
  const lines = ['', template('fragments/skill-catalog-header.md')];
  for (const skill of skills) {
    lines.push(
      renderTemplate(template('fragments/skill-catalog-line.md'), {
        name: skill.name,
        description: skill.description,
      }),
    );
  }
  return lines.join('\n');
}

function buildRuntimeContext(cwd?: string): string {
  const now = new Date();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
  const lines = [
    `Current date: ${formatDate(now, timezone)}`,
    `Current time: ${formatTime(now, timezone)}`,
    `Timezone: ${timezone}`,
    `OS: ${type()} ${release()} (${platform()}/${arch()})`,
    `Shell: ${process.env.SHELL || 'unknown'}`,
  ];
  if (cwd) lines.push(`Working directory: ${cwd}`);
  return lines.map((line) => `- ${line}`).join('\n');
}

function formatDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(date);
}

function template(relativePath: string): string {
  if (ROOT_PROMPTS_DIR === null) {
    throw new Error('root prompts directory not found; expected prompts/ at the repo root');
  }
  const path = join(ROOT_PROMPTS_DIR, relativePath);
  try {
    return readFileSync(path, 'utf-8').trimEnd();
  } catch {
    throw new Error(`required prompt template missing: prompts/${relativePath}`);
  }
}

function readVerbosityGuide(): Record<Verbosity, string> {
  const raw = template('fragments/verbosity-guide.json');
  const parsed: unknown = JSON.parse(raw);
  if (!isVerbosityGuide(parsed)) {
    throw new Error('invalid prompts/fragments/verbosity-guide.json');
  }
  return parsed;
}

function renderTemplate(t: string, vars: Record<string, string>): string {
  return t.replace(/\{\{([a-z_]+)\}\}/g, (_match, key: string) => vars[key] ?? '');
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, Object.keys(flattenKeys(value)).sort(), 2);
}

function flattenKeys(value: unknown, keys: Record<string, true> = {}): Record<string, true> {
  if (Array.isArray(value)) {
    for (const item of value) flattenKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      keys[key] = true;
      flattenKeys(nested, keys);
    }
  }
  return keys;
}

function isVerbosityGuide(value: unknown): value is Record<Verbosity, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.terse === 'string' &&
    typeof record.standard === 'string' &&
    typeof record.detailed === 'string'
  );
}

function findRootPromptsDir(): string | null {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, 'prompts');
    if (existsSync(join(candidate, 'roles', 'brain-worker.md'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}...` : t;
}
