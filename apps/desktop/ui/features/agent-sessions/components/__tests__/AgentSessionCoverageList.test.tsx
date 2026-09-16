import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { IntegrationCoverage } from '../../../../entities/agent-session/model/contracts.js';
import { AgentSessionCoverageList } from '../AgentSessionCoverageList.js';
import { AgentSessionEmptyState } from '../AgentSessionEmptyState.js';

let host: HTMLDivElement;
let root: Root;

const coverage: IntegrationCoverage[] = [
  {
    integrationId: 'codex', displayName: 'Codex', state: 'ready',
    recordsExamined: 2, recordsAdmitted: 2, recordsOmitted: 0, stale: false,
  },
  {
    integrationId: 'claude_code', displayName: 'Claude Code', state: 'no_local_history',
    recordsExamined: 0, recordsAdmitted: 0, recordsOmitted: 0, stale: false,
  },
  {
    integrationId: 'pi', displayName: 'Pi', state: 'unavailable',
    recordsExamined: 0, recordsAdmitted: 0, recordsOmitted: 0, stale: true,
  },
  {
    integrationId: 'opencode', displayName: 'OpenCode', state: 'timed_out',
    recordsExamined: 1, recordsAdmitted: 0, recordsOmitted: 1, stale: true,
  },
  {
    integrationId: 'copilot', displayName: 'Copilot', state: 'permission_needed',
    recordsExamined: 0, recordsAdmitted: 0, recordsOmitted: 0, stale: false,
  },
];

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

test('keeps collapsed coverage summary, accessible disclosure, and status copy', async () => {
  const onToggleExpanded = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionCoverageList
        coverage={coverage}
        expanded={false}
        onToggleExpanded={onToggleExpanded}
        showAll={false}
        onToggleShowAll={vi.fn()}
        renderAgentMark={renderAgentMark}
      />,
    );
  });

  const heading = host.querySelector<HTMLButtonElement>('#agent-session-coverage-heading');
  expect(heading?.getAttribute('aria-expanded')).toBe('false');
  expect(heading?.querySelectorAll('[data-agent-mark]').length).toBe(3);
  expect(heading?.textContent).toContain(String(coverage.length));
  await act(async () => heading?.click());
  expect(onToggleExpanded).toHaveBeenCalledOnce();

  const content = host.querySelector('#agent-session-coverage-content');
  expect(content?.getAttribute('aria-hidden')).toBe('true');
  expect(content?.textContent).toContain('Activity found.');
  expect(content?.textContent).toContain("Couldn't update this agent's activity.");
});

test('keeps the first-four disclosure and delegates its show-all transition', async () => {
  const onToggleShowAll = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionCoverageList
        coverage={coverage}
        expanded={true}
        onToggleExpanded={vi.fn()}
        showAll={false}
        onToggleShowAll={onToggleShowAll}
        renderAgentMark={renderAgentMark}
      />,
    );
  });

  expect(host.querySelector('#agent-session-coverage-content')?.getAttribute('aria-hidden')).toBe('false');
  expect(host.querySelectorAll('li')).toHaveLength(4);
  const showAll = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Show all');
  await act(async () => showAll?.click());
  expect(onToggleShowAll).toHaveBeenCalledOnce();
});

test('renders the supplied zero-state action without taking callback ownership', async () => {
  const onManageAgents = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionEmptyState title="No agent sessions for this Project." detail="Sessions from your coding agents will appear here.">
        <button type="button" onClick={onManageAgents}>Manage agents</button>
      </AgentSessionEmptyState>,
    );
  });

  expect(host.textContent).toContain('No agent sessions for this Project.');
  expect(host.textContent).toContain('Sessions from your coding agents will appear here.');
  await act(async () => host.querySelector('button')?.click());
  expect(onManageAgents).toHaveBeenCalledOnce();
});
