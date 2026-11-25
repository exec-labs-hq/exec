import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { parseHarnessActivity, type HarnessTranscriptTurn } from './harness-transcript/public.js';
import type { ThreadActivityEntry } from './thread-primitives.js';

export interface TurnPlan {
  id: string;
  folder: string;
  title: string;
}

export interface TurnEditor {
  projectId: string;
  slug: string;
  title: string;
  draft: boolean;
}

export interface TurnResourcesPort {
  resolvePlan: (id: string) => Promise<TurnPlan | null>;
  resolveEditors: (projectIds: readonly string[]) => Promise<readonly TurnEditor[]>;
  subscribeEditors: (listener: () => void) => () => void;
  openPlan: (plan: TurnPlan) => void;
  openEditor: (editor: TurnEditor, isCurrent: () => boolean) => Promise<void>;
}

const OPEN_VIDEO = /^(?:(?:mcp__)?exec(?:_[0-9a-f]{24})?(?:__|[./:]))?video_open$/;
const WRITE_MOTION = /^(?:(?:mcp__)?exec(?:_[0-9a-f]{24})?(?:__|[./:]))?video_motion_write$/;
const EXEC_SERVER = /^exec(?:_[0-9a-f]{24})?$/;
const PROJECT_ID = /^cp_[a-f0-9-]{1,60}$/;
const EDITOR_FOLDER = /^(drafts\/)?editor\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/;
const PLAN_CONFIRMATION = /(?:^|\n)(EXE-[1-9][0-9]{0,8}) is planned\. Reply "approved" to start implementation\.\s*$/;

/** The planner's final line prompts discovery. The native board still determines the plan's identity. */
export function plannedResultId(assistantText: string | null): string | null {
  return assistantText?.match(PLAN_CONFIRMATION)?.[1] ?? null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readJson(text: string): unknown {
  if (text.length > 65_536) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** Native harnesses store MCP results as JSON, text, or MCP content blocks. */
function toolValue(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4) return null;
  if (typeof value === 'string') return toolValue(readJson(value), depth + 1);
  if (Array.isArray(value)) {
    for (const entry of value) {
      const result = toolValue(entry, depth + 1);
      if (result) return result;
    }
    return null;
  }
  const data = record(value);
  if (!data || data.isError === true || record(record(data.details)?.execMcp)?.isError === true) return null;
  if (typeof data.canvas === 'string' || writtenClipId(data) !== null) return data;
  return toolValue(data.structuredContent ?? record(record(data.details)?.execMcp)?.structuredContent
    ?? data.content ?? data.result ?? data.output ?? data.text, depth + 1);
}

function toolBlock(blocks: readonly HarnessContentBlock[], kind: 'input' | 'output'): Record<string, unknown> | null {
  for (const block of blocks) {
    if (block.semanticType !== `tool.${kind}` || !block.complete) continue;
    const storage = block.storage;
    const value = toolValue(storage.kind === 'inline_json' ? storage.value : storage.kind === 'inline_text' ? storage.text : null);
    if (value) return value;
  }
  return null;
}

function execToolName(activity: ThreadActivityEntry, blocks: readonly HarnessContentBlock[]): string {
  const identity = blocks.find((block) => block.semanticType === 'tool.identity')?.storage;
  if (identity?.kind === 'inline_json') {
    const tool = record(identity.value);
    if (typeof tool?.server === 'string') {
      return EXEC_SERVER.test(tool.server) && typeof tool.tool === 'string' ? tool.tool : '';
    }
  }
  if (activity.label.startsWith('Called ') && activity.detail?.startsWith('via ') && EXEC_SERVER.test(activity.detail.slice(4))) {
    return activity.label.slice(7);
  }
  return activity.label;
}

/** A successful write returns the clip object with its version token. A conflict, or a refused write, has no clip. */
function writtenClipId(output: Record<string, unknown>): string | null {
  const clip = record(output.clip);
  return typeof clip?.id === 'string' && clip.id !== '' && typeof output.version === 'string' ? clip.id : null;
}

function openedEditor(output: Record<string, unknown>): TurnEditor | null {
  const { canvas, title, folder } = output;
  if (typeof canvas !== 'string' || !PROJECT_ID.test(canvas) || typeof title !== 'string' || !title.trim()
    || title.length > 512 || typeof folder !== 'string') return null;
  const destination = EDITOR_FOLDER.exec(folder);
  if (!destination) return null;
  return { projectId: canvas, title, slug: destination[2]!, draft: destination[1] !== undefined };
}

/** Resources come from completed tool results, never from model-written links or example IDs. */
export function turnEditorResources(turn: HarnessTranscriptTurn): { editors: readonly TurnEditor[]; motionIds: readonly string[] } {
  const editors = new Map<string, TurnEditor>();
  const motionIds = new Set<string>();
  for (const row of turn.rows) {
    const items = row.kind === 'activity_run' ? row.items : row.kind === 'item' ? [row.item] : [];
    for (const item of items) {
      const activity = parseHarnessActivity(item);
      if (activity?.status !== 'completed') continue;
      const name = execToolName(activity, item.contentBlocks);
      if (OPEN_VIDEO.test(name)) {
        const output = toolBlock(item.contentBlocks, 'output');
        const editor = output && openedEditor(output);
        if (editor) editors.set(editor.projectId, editor);
      } else if (WRITE_MOTION.test(name)) {
        const output = toolBlock(item.contentBlocks, 'output');
        const id = toolBlock(item.contentBlocks, 'input')?.canvas;
        if (output && typeof id === 'string' && PROJECT_ID.test(id) && writtenClipId(output) !== null) motionIds.add(id);
      }
    }
  }
  for (const id of editors.keys()) motionIds.delete(id);
  return { editors: [...editors.values()], motionIds: [...motionIds] };
}
