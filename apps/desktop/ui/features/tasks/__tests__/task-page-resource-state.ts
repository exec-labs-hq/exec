import { vi } from 'vitest';
import type { LeaveDecision } from '../../../components/navigation-guard/public.js';
import type { DraftCloseChoice } from '../../studio/runtime/workspace-discard.js';
import type { SaveOutcome } from '../../studio/runtime/workspace-naming.js';

/** Shared mutable state behind the mocked collaborators. One instance per test file. */
export const chatMounts = { count: 0 };
export const viewerMounts = { count: 0 };
export const guards = {
  leave: null as null | (() => Promise<LeaveDecision>),
  popOut: vi.fn<(tabId: string) => void>(),
  returnTab: vi.fn<(tabId: string) => void>(),
  browserDetach: vi.fn<(label: string, url?: string) => Promise<void>>(async () => undefined),
  browserWindowChange: null as null | ((label: string, detached: boolean, page?: { url: string; title: string }) => void),
};
export const owner = {
  lookup: vi.fn<() => { getSnapshot: () => { clientId: string } } | null>(() => null),
  settleAll: vi.fn<() => Promise<boolean>>(async () => true),
  closeTab: vi.fn<() => Promise<boolean>>(async () => true),
  askDraftClose: vi.fn<(tabId: string) => Promise<DraftCloseChoice>>(async () => 'cancel'),
  publishNamed: vi.fn<(tabId: string) => Promise<SaveOutcome>>(async () => 'saved'),
  keepDraft: vi.fn<(tabId: string) => Promise<boolean>>(async () => true),
  discardDraft: vi.fn<(tabId: string) => Promise<boolean>>(async () => true),
};
