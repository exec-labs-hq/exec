import type { ReactNode } from 'react';
import type { ComposerContextGlyph } from './context.js';
import type { PromptAttachment } from '../attachments/public.js';

/** The accessory is one more picker of the selector row; its open flag lives in the shared picker state. */
export interface ComposerAccessoryContext {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The row is too narrow for text labels: show an icon and put the text in a tooltip. */
  compact: boolean;
}
export type ComposerSelectorAccessory = (context: ComposerAccessoryContext) => ReactNode;
export interface ComposerWorkspaceDraft { text: string; attachments: readonly PromptAttachment[] }
export type ComposerWorkspaceSelector = (context: ComposerAccessoryContext & {
  draft: ComposerWorkspaceDraft;
  getDraft: () => ComposerWorkspaceDraft;
  agent: { harnessId: string; modelId: string | null } | null;
}) => ReactNode;

/** Most rows the mention palette shows, like the slash palette's own cap. */
export const MENTION_ROWS = 12;

export interface ComposerMentionOption {
  id: string;
  label: string;
  detail: string;
  glyph: ComposerContextGlyph;
}
export interface ComposerMentionResult {
  options: readonly ComposerMentionOption[];
  /** More matches exist than were returned. */
  truncated: boolean;
}
/** Neutral `@` source. `search` is synchronous and bounded; `onSelect` returns false when the option went stale. */
export interface ComposerMentionSource {
  search: (query: string, limit: number) => ComposerMentionResult;
  onSelect: (optionId: string) => boolean;
}

/**
 * Swarm is one setting of the chat, owned by the host app. The composer only shows and flips it,
 * so it never learns how or where the setting is stored.
 */
export interface ComposerSwarmChoice {
  enabled: boolean;
  applyToSession: (conversationId: string) => Promise<void>;
  /** Retire the draft only after its first message was accepted. */
  onSessionAccepted?: (conversationId: string) => void;
}

export interface ComposerSwarmPort extends ComposerSwarmChoice {
  /** Native settings or the selected agent/mode currently prevent delegation. */
  disabledReason?: string | null;
  refreshAvailability?: () => void;
  /** Saved at once for an existing chat, and held until the first message otherwise. */
  onChange: (enabled: boolean) => void;
  /** Why the last change was not saved, when it was not. */
  error: string | null;
  /** Forgets that error once the person has seen it. */
  clearError: () => void;
}
