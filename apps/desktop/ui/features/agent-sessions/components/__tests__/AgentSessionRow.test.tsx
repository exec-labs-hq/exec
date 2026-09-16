import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { AgentSessionSummary } from '../../../../entities/agent-session/model/contracts.js';
import { AgentSessionGroupAgents } from '../AgentSessionGroupAgents.js';
import { AgentSessionRow } from '../AgentSessionRow.js';

let host: HTMLDivElement;
let root: Root;

const session = (overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary => ({
  id: 'session_1',
  origin: 'exec',
  experience: 'managed',
  agentId: 'codex',
  title: 'Fix the tests',
  updatedAt: Date.now() / 1000,
  resume: 'available',
  resumeReason: null,
  workingCopyLabel: null,
  canContinue: false,
  stale: false,
  ...overrides,
});

const renderAgentMark = (agentId: string): React.JSX.Element => (
  <span key={agentId} data-agent-mark={agentId}>{agentId}</span>
);

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps the direct primary action and keyboard-reachable row menu', async () => {
  const onActivate = vi.fn();
  const onContinue = vi.fn();
  const onOpenMenu = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionRow
        session={session()}
        selected={true}
        busy={false}
        failure={null}
        onActivate={onActivate}
        onContinue={onContinue}
        onOpenMenu={onOpenMenu}
        renderAgentMark={renderAgentMark}
      />,
    );
  });

  const primary = host.querySelector<HTMLButtonElement>('button[title="Fix the tests"]');
  await act(async () => primary?.click());
  expect(onActivate).toHaveBeenCalledOnce();
  expect(onContinue).not.toHaveBeenCalled();

  const menu = host.querySelector<HTMLButtonElement>('[aria-label="More actions for Fix the tests"]');
  menu?.focus();
  expect(document.activeElement).toBe(menu);
  await act(async () => menu?.click());
  expect(onOpenMenu).toHaveBeenCalledOnce();
  expect(onOpenMenu.mock.calls[0]?.[0]).toEqual({ x: 0, y: 0 });
  expect(onOpenMenu.mock.calls[0]?.[1]).toBe(menu);
});

test('makes a safe continuation primary while retaining the unavailable copy', async () => {
  const onActivate = vi.fn();
  const onContinue = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionRow
        session={session({
          resume: 'unavailable',
          resumeReason: 'working_copy_unavailable',
          canContinue: true,
          workingCopyLabel: 'Previous project',
        })}
        selected={false}
        busy={false}
        failure={null}
        onActivate={onActivate}
        onContinue={onContinue}
        onOpenMenu={vi.fn()}
        renderAgentMark={renderAgentMark}
      />,
    );
  });

  const primary = host.querySelector<HTMLButtonElement>('button[title="Fix the tests"]');
  expect(primary?.textContent).toContain('Deleted');
  expect(primary?.textContent).toContain('Previous project');
  expect(primary?.getAttribute('aria-label')).toContain('Continue in new session is available');
  await act(async () => primary?.click());
  expect(onContinue).toHaveBeenCalledOnce();
  expect(onActivate).not.toHaveBeenCalled();
});

test('collapses newest distinct agent marks to three and keeps them assistive-technology silent', () => {
  const markup = renderToStaticMarkup(
    <AgentSessionGroupAgents
      rows={[
        session({ id: 'one', agentId: 'codex' }),
        session({ id: 'two', agentId: 'claude_code' }),
        session({ id: 'three', agentId: 'codex' }),
        session({ id: 'four', agentId: 'pi' }),
        session({ id: 'five', agentId: 'opencode' }),
      ]}
      renderAgentMark={renderAgentMark}
    />,
  );

  expect(markup).toContain('aria-hidden="true"');
  expect(markup).toContain('data-agent-mark="codex"');
  expect(markup).toContain('data-agent-mark="claude_code"');
  expect(markup).toContain('data-agent-mark="pi"');
  expect(markup).not.toContain('data-agent-mark="opencode"');
});
