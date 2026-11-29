import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import { useLoopsRootController } from '../hooks/useLoopsRootController.js';
import { emptyDraft } from '../model/loop-configuration.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), refresh: vi.fn(), toast: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invoke }));
vi.mock('../../../components/toast.js', () => ({ showErrorToast: mocks.toast }));
vi.mock('../hooks/useLoopsIndex.js', () => ({ useLoops: () => ({ loops: [], refresh: mocks.refresh }) }));

test('creates the Loop and its selected grants in one operation, keeping the draft if it fails', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const hostId = 'ssh_0123456789abcdef';
  const repositoryId = `${hostId}__repo-1`;
  const props: LoopsRootProps = {
    route: { kind: 'new' },
    projects: [],
    onNavigate: vi.fn(),
    onConfirmLeave: async () => true,
    onNavigateAfterLeaveConfirmed: vi.fn(),
    onOpenThread: vi.fn(),
  };
  const draft = {
    ...emptyDraft(repositoryId, 'Keep documentation current'),
    name: 'Review documentation',
    pendingMcpGrants: [{
      id: 'docs', name: 'Docs', type: 'http' as const, harnessId: 'codex',
      enabled: true, url: 'https://mcp.example.test/docs', envKeys: [], headerKeys: [],
    }],
  };
  let controller: ReturnType<typeof useLoopsRootController>;
  function Probe(): null {
    controller = useLoopsRootController(props);
    return null;
  }
  mocks.invoke.mockImplementation(async (_command: string, payload: { initial_mcp_grants?: unknown[] }) => {
    if (payload.initial_mcp_grants) throw new Error('grant unavailable');
    return { loopId: `${hostId}__loop-1` };
  });

  try {
    await act(async () => root.render(<Probe />));
    await act(async () => controller.setDraft(draft));
    await act(async () => controller.createLoop(draft));

    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('loop_save', expect.objectContaining({
      repository_id: repositoryId,
      action: 'create',
      initial_mcp_grants: [{
        server_id: 'docs', transport: 'http', endpoint_or_command: 'https://mcp.example.test/docs',
        args: [], allowed_effects: [],
      }],
    }));
    expect(controller!.draft).toEqual(draft);
    expect(controller!.error).toContain("Couldn't create the Loop");
    expect(props.onNavigate).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
