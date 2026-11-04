import { createElement, useEffect, type ReactNode } from 'react';
import { vi } from 'vitest';
import type { LeaveDecision } from '../../../components/navigation-guard/public.js';
import type { PersonalResourceOpenRequest, PersonalResult } from '../model/personal-types.js';
import type { LiveTaskChatProps } from '../components/LiveTaskChat.js';
import { chatMounts, guards, owner } from './task-page-resource-state.js';

/** Factories for vi.mock. Each test file calls vi.mock with `() => import(...)` so hoisting stays per file. */
export const studioMock = () => ({
  StudioWorkspaceProvider: ({ children }: { children: ReactNode }) => children,
  useStudioWorkspace: () => owner,
  useCanvasPopoutHost: () => ({ popOutCanvasTab: guards.popOut, returnCanvasTab: guards.returnTab }),
});
export const navigationGuardMock = () => ({
  useLeaveGuard: (guard: () => Promise<LeaveDecision>) => { guards.leave = guard; },
});
export const artifactsMock = () => ({
  useArtifactDraftCommands: () => ({ closeArtifactDraft: async () => 'closed', saveArtifactDraft: async () => 'saved', duplicateArtifactTab: async () => undefined }),
});
export const tauriArtifactsMock = () => ({ artifactProjectRename: vi.fn(), artifactProjectRestore: vi.fn() });

type Claim = { workerId: string; generation: number; reportRevision: number };
export const openRequest = (
  conversationId: string, resourceId: string, title: string, claim: Claim | null = null, kind: 'document' | 'canvas' = 'document',
): PersonalResourceOpenRequest => ({
  conversationId, workerId: claim?.workerId ?? null, generation: claim?.generation ?? null, reportRevision: claim?.reportRevision ?? null,
  resource: { resourceId, kind, title, version: '1', state: 'saved' },
});

const observed: PersonalResult = {
  kind: 'result', id: 'result-1', workerId: null, generation: null, reportRevision: null,
  resource: { resourceId: 'doc-1', kind: 'document', title: 'Report v2', version: '2', state: 'saved' },
};
const workerB: Claim = { workerId: 'worker-b', generation: 5, reportRevision: 9 };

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
    button('open-foreign', openRequest('other-chat', 'doc-9', 'Foreign')),
    createElement('button', { onClick: () => props.onResultsObserved?.([observed]) }, 'observe'));
}
export const liveTaskChatMock = () => ({ LiveTaskChat: FakeLiveTaskChat });
