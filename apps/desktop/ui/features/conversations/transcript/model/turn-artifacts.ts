import type { HarnessTranscriptTurn } from './harness-transcript/public.js';

/** An artifact an agent wrote during a turn, as the transcript card needs to show it. */
export interface TurnArtifact {
  artifactId: string;
  slug: string;
  title: string;
  /** Unsaved: it lives in Exec's own storage until the person saves it into the project. */
  draft: boolean;
}

/**
 * What the transcript needs from the artifacts feature, supplied by the app so conversations never
 * import it. With no port the transcript simply shows no artifact cards.
 */
export interface TurnArtifactsPort {
  /** A location change on another surface invalidates previously loaded cards. */
  subscribe?: (listener: () => void) => () => void;
  /** Artifacts written to at or after `since` (unix seconds). Rejects when they cannot be listed. */
  changedSince: (since: number) => Promise<readonly TurnArtifact[]>;
  /** Shows the artifact beside the chat. */
  open: (artifact: TurnArtifact) => Promise<void>;
  /** `needs-name` saves nothing: the artifact opened and its title is asking for a real name. */
  save: (artifact: TurnArtifact) => Promise<'saved' | 'needs-name'>;
}

const ARTIFACT_ID_PATTERN = /^art_[0-9a-f-]+$/;
const READ_ONLY_ARTIFACT_TOOLS = /(?:^|__|\/|:)artifact_(?:list|read|inspect)$/;

function isArtifactId(value: unknown): value is string {
  return typeof value === 'string' && ARTIFACT_ID_PATTERN.test(value);
}

function collectFromValue(value: unknown, target: Set<string>, depth = 0): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        collectFromValue(JSON.parse(trimmed), target, depth + 1);
      } catch {
        // Ignore non-JSON text blocks.
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectFromValue(entry, target, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  // Skip read-only `artifact_list` (`artifacts` array) and `artifact_read` (`activeVersionId`).
  if ('activeVersionId' in record || Array.isArray(record.artifacts)) return;
  if (isArtifactId(record.artifactId)) target.add(record.artifactId);
  if (isArtifactId(record.artifact) && ('files' in record || 'edits' in record)) {
    target.add(record.artifact);
  }
  for (const key of ['content', 'result', 'output', 'data', 'text', 'value']) {
    if (key in record) collectFromValue(record[key], target, depth + 1);
  }
}

/**
 * Extracts the exact `art_<uuid>` IDs opened, written, or patched by tool calls in this turn,
 * so a chat only renders artifacts it actually produced rather than everything in the worktree bucket.
 */
export function turnArtifactIds(turn: HarnessTranscriptTurn): readonly string[] {
  const ids = new Set<string>();
  for (const row of turn.rows) {
    const items = row.kind === 'activity_run' ? row.items : row.kind === 'item' ? [row.item] : [];
    for (const item of items) {
      if (item.payloadJson) {
        try {
          const meta = JSON.parse(item.payloadJson) as { label?: string; detail?: string };
          if (
            (meta.label && READ_ONLY_ARTIFACT_TOOLS.test(meta.label)) ||
            (meta.detail && READ_ONLY_ARTIFACT_TOOLS.test(meta.detail))
          ) {
            continue;
          }
        } catch {
          // Ignore malformed activity metadata.
        }
      }
      for (const block of item.contentBlocks) {
        if (block.storage.kind === 'inline_json') collectFromValue(block.storage.value, ids);
        else if (block.storage.kind === 'inline_text') collectFromValue(block.storage.text, ids);
      }
    }
  }
  return [...ids];
}
