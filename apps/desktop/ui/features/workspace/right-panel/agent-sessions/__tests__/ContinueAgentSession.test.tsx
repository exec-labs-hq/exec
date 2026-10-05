import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSessionSummary } from '../../../../../entities/agent-session/model/contracts.js';
import { ContinueAgentSession } from '../ContinueAgentSession.js';

vi.mock('../../../../agents/public.js', () => ({
  HarnessIcon: () => <span />,
  useReadyHarnesses: () => ({ items: [{ harnessId: 'codex', displayName: 'Codex' }] }),
}));
vi.mock('../../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: [
    { id: 'terminal:curated:antigravity', displayName: 'Antigravity', icon: 'antigravity' },
    { id: 'terminal:custom:my-agent', displayName: 'My agent', icon: 'custom_terminal' },
  ] }),
  launchableTerminalAgents: (items: unknown[]) => items,
}));

afterEach(() => vi.clearAllMocks());

it.each([
  ['Codex', 'chat:codex'],
  ['Antigravity', 'terminal:curated:antigravity'],
  ['My agent', 'terminal:custom:my-agent'],
])('forks to %s using its exact catalog identity', async (label, id) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  try {
    await act(async () => root.render(<ContinueAgentSession session={{ resumeReason: null } as AgentSessionSummary} onCancel={vi.fn()} onConfirm={onConfirm} />));
    expect(host.textContent).toContain('Managed agents');
    expect(host.textContent).toContain('Terminal agents');
    const pick = [...host.querySelectorAll('button')].find((button) => button.textContent === label)!;
    await act(async () => pick.click());
    expect(host.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(`Fork with ${label}?`);
    const confirm = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Fork')!;
    await act(async () => confirm.click());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(id);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
