import { createElement, useEffect, type ReactNode } from 'react';
import { vi } from 'vitest';
import type { LeaveDecision } from '../../../components/navigation-guard/public.js';
import type { PersonalResourceOpenRequest, PersonalResult } from '../model/personal-types.js';
import type { LiveTaskChatProps } from '../components/LiveTaskChat.js';
import type { PersonalOverview } from '../model/personal-overview.js';
import { chatMounts, guards, owner } from './task-page-resource-state.js';

/** Factories for vi.mock. Each test file calls vi.mock with `() => import(...)` so hoisting stays per file. */
export const studioMock = () => ({
  StudioWorkspaceProvider: ({ children }: { children: ReactNode }) => children,
  useStudioWorkspace: () => owner,
  usePendingCanvasTitles: () => new Map(),
  useSavedCanvasRefresh: () => undefined,
  useCanvasPopoutHost: () => ({ popOutCanvasTab: guards.popOut, returnCanvasTab: guards.returnTab }),
});
export const navigationGuardMock = () => ({
  useLeaveGuard: (guard: () => Promise<LeaveDecision>) => { guards.leave = guard; },
});
export const artifactsMock = () => ({
  useArtifactDraftCommands: () => ({ closeArtifactDraft: async () => 'closed', saveArtifactDraft: async () => 'saved', duplicateArtifactTab: async () => undefined }),
});
export const tauriArtifactsMock = () => ({ artifactProjectRename: vi.fn(), artifactProjectRestore: vi.fn() });
export const tauriBrowserMock = async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  browserDetach: guards.browserDetach,
  onBrowserWindowChange: vi.fn((handler: (label: string, detached: boolean, page?: { url: string; title: string }) => void) => {
    guards.browserWindowChange = handler;
    return Promise.resolve(() => { if (guards.browserWindowChange === handler) guards.browserWindowChange = null; });
  }),
});

type Claim = { workerId: string; generation: number; reportRevision: number };
export const openRequest = (
  conversationId: string, resourceId: string, title: string, claim: Claim | null = null, kind: 'document' | 'canvas' | 'browser' = 'document',
): PersonalResourceOpenRequest => ({
  conversationId, workerId: claim?.workerId ?? null, generation: claim?.generation ?? null, reportRevision: claim?.reportRevision ?? null,
  resource: { resourceId, kind, title, version: '1', state: 'saved' },
});

const observedDraft: PersonalResult = {
  kind: 'result', id: 'result-1', workerId: null, generation: null, reportRevision: null,
  resource: { resourceId: 'doc-1', kind: 'document', title: 'Report draft', version: '1', state: 'draft' },
};
const observed: PersonalResult = {
  kind: 'result', id: 'result-1', workerId: null, generation: null, reportRevision: null,
  resource: { resourceId: 'doc-1', kind: 'document', title: 'Report v2', version: '2', state: 'saved' },
};
const workerB: Claim = { workerId: 'worker-b', generation: 5, reportRevision: 9 };

/** What a chat with one worker waiting on the person and one working would announce. */
export const sampleOverview: PersonalOverview = (() => {
  const asking = { workerId: 'w-ask', harnessId: 'claude_code', title: 'Pick a venue', label: 'Needs your answer', tone: 'warning' as const, depth: 0, ask: 'Park or beach?' };
  const working = { workerId: 'w-run', harnessId: 'codex', title: 'Draft the checklist', label: 'Working', tone: 'active' as const, depth: 1, ask: null };
  return { needsYou: [asking], work: [asking, working], summary: '1 needs you, 1 working' };
})();

export function FakeLiveTaskChat(props: LiveTaskChatProps): ReactNode {
  useEffect(() => { chatMounts.count += 1; }, []);
  const id = props.conversationId;
  const button = (label: string, request: PersonalResourceOpenRequest) =>
    createElement('button', { key: label, onClick: () => props.onOpenResource?.(request) }, label);
  return createElement('div', { 'data-testid': 'chat' },
    createElement('textarea', { 'aria-label': 'draft' }),
    button('open-1', openRequest(id, 'doc-1', 'Report')),
    button('open-2', openRequest(id, 'doc-2', 'Plan')),
    button('open-1-worker-b', openRequest(id, 'doc-1', 'Report', workerB)),
    button('open-canvas', openRequest(id, 'canvas-1', 'Layout', null, 'canvas')),
    button('open-browser', openRequest(id, 'browser:b1', 'Docs', null, 'browser')),
    button('open-foreign', openRequest('other-chat', 'doc-9', 'Foreign')),
    createElement('button', { onClick: () => props.onResultsObserved?.([observedDraft]) }, 'observe-draft'),
    createElement('button', { onClick: () => props.onResultsObserved?.([observed]) }, 'observe'),
    createElement('button', { onClick: () => props.onOverviewObserved?.(sampleOverview) }, 'announce-work'),
    createElement('output', { 'data-testid': 'right-inset' }, String(props.rightInset ?? 0)),
    createElement('output', { 'data-testid': 'focus' }, props.focusWorkerId ?? ''),
    createElement('button', { onClick: () => props.onWorkerFocused?.() }, 'row-focused'),
    createElement('button', { onClick: () => props.onStateChange?.('ready') }, 'state-ready'));
}
export const liveTaskChatMock = () => ({ LiveTaskChat: FakeLiveTaskChat });
